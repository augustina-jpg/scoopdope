#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, String, Symbol, Vec,
};

#[contracttype]
pub enum DataKey {
    Admin,
    NFTOwner(u32),                    // nft_id -> owner
    NFTMetadata(u32),                 // nft_id -> metadata
    CourseNFTs(Address),              // owner -> Vec<nft_id>
    NextNFTId,
    RoyaltyBasis(u32),                // nft_id -> royalty basis points
    RoyaltyRecipient(u32),            // nft_id -> instructor address
    AccessRights(u32, Address),       // (nft_id, holder) -> has_access
    CompletionNFT(Address, Symbol),   // (owner, course_id) -> nft_id
    CallerWhitelist,                  // Vec<Address> of authorised cross-contract callers
    Governance,                       // Address of the governance contract
}

#[contracttype]
#[derive(Clone)]
pub struct NFTMetadata {
    pub nft_id: u32,
    pub course_id: Symbol,
    pub course_name: String,
    pub owner: Address,
    pub purchase_date: u64,
    pub royalty_basis: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct CourseNFT {
    pub nft_id: u32,
    pub course_id: Symbol,
    pub owner: Address,
    pub instructor: Address,
    pub purchase_price: i128,
}

#[contract]
pub struct NFTContract;

#[contractimpl]
impl NFTContract {
    pub fn initialize(env: Env, admin: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::NextNFTId, &0_u32);
        let whitelist: Vec<Address> = Vec::new(&env);
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &whitelist);
    }

    pub fn get_admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    /// Set the governance contract address. Only the admin may do this.
    pub fn set_governance(env: Env, admin: Address, governance: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set governance");
        env.storage().instance().set(&DataKey::Governance, &governance);
    }

    pub fn get_caller_whitelist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Update the cross-contract caller whitelist. Must be invoked by the
    /// governance contract (or the admin before governance is configured).
    pub fn update_caller_whitelist(env: Env, caller: Address, whitelist: Vec<Address>) {
        caller.require_auth();
        let governance: Option<Address> = env.storage().instance().get(&DataKey::Governance);
        match governance {
            Some(gov) => assert!(caller == gov, "Only governance can update whitelist"),
            None => {
                let stored_admin: Address =
                    env.storage().instance().get(&DataKey::Admin).unwrap();
                assert!(caller == stored_admin, "Only governance can update whitelist");
            }
        }
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &whitelist);
    }

    fn require_whitelisted_caller(env: &Env, caller: &Address) {
        let allowed_callers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_default();
        assert!(
            allowed_callers.contains(caller),
            "Caller not authorised"
        );
    }

    pub fn mint_course_nft(
        env: Env,
        caller: Address,
        owner: Address,
        course_id: Symbol,
        course_name: String,
        instructor: Address,
        purchase_price: i128,
        royalty_basis: u32,
    ) -> u32 {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);
        assert!(royalty_basis <= 10000, "Royalty basis must be <= 10000");

        let nft_id_key = DataKey::NextNFTId;
        let nft_id: u32 = env.storage().instance().get(&nft_id_key).unwrap_or(0);

        let metadata = NFTMetadata {
            nft_id,
            course_id: course_id.clone(),
            course_name,
            owner: owner.clone(),
            purchase_date: env.ledger().timestamp(),
            royalty_basis,
        };

        env.storage()
            .instance()
            .set(&DataKey::NFTMetadata(nft_id), &metadata);
        env.storage()
            .instance()
            .set(&DataKey::NFTOwner(nft_id), &owner);
        env.storage()
            .instance()
            .set(&DataKey::RoyaltyBasis(nft_id), &royalty_basis);
        env.storage()
            .instance()
            .set(&DataKey::RoyaltyRecipient(nft_id), &instructor);

        // Add to owner's NFT list
        let owner_key = DataKey::CourseNFTs(owner.clone());
        let mut nfts: Vec<u32> = env
            .storage()
            .instance()
            .get(&owner_key)
            .unwrap_or_else(|| Vec::new(&env));
        nfts.push_back(nft_id);
        env.storage().instance().set(&owner_key, &nfts);

        // Grant access to owner
        env.storage()
            .instance()
            .set(&DataKey::AccessRights(nft_id, owner.clone()), &true);

        env.storage()
            .instance()
            .set(&nft_id_key, &(nft_id + 1));

        env.events().publish(
            (symbol_short!("nft"), symbol_short!("minted")),
            (nft_id, course_id, owner, purchase_price),
        );

        nft_id
    }

    /// Mint a non-transferable completion badge NFT for a learner who finished a course.
    /// Returns the newly minted NFT id. Reverts if the learner already holds a
    /// completion NFT for the given course.
    pub fn mint_completion_nft(
        env: Env,
        caller: Address,
        owner: Address,
        course_id: Symbol,
        course_name: String,
    ) -> u32 {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);

        let completion_key = DataKey::CompletionNFT(owner.clone(), course_id.clone());
        assert!(
            !env.storage().instance().has(&completion_key),
            "Completion NFT already minted"
        );

        let nft_id_key = DataKey::NextNFTId;
        let nft_id: u32 = env.storage().instance().get(&nft_id_key).unwrap_or(0);

        let metadata = NFTMetadata {
            nft_id,
            course_id: course_id.clone(),
            course_name,
            owner: owner.clone(),
            purchase_date: env.ledger().timestamp(),
            royalty_basis: 0,
        };

        env.storage()
            .instance()
            .set(&DataKey::NFTMetadata(nft_id), &metadata);
        env.storage()
            .instance()
            .set(&DataKey::NFTOwner(nft_id), &owner);
        env.storage()
            .instance()
            .set(&DataKey::RoyaltyBasis(nft_id), &0_u32);
        env.storage()
            .instance()
            .set(&DataKey::RoyaltyRecipient(nft_id), &owner);

        // Add to owner's NFT list
        let owner_key = DataKey::CourseNFTs(owner.clone());
        let mut nfts: Vec<u32> = env
            .storage()
            .instance()
            .get(&owner_key)
            .unwrap_or_else(|| Vec::new(&env));
        nfts.push_back(nft_id);
        env.storage().instance().set(&owner_key, &nfts);

        // Grant access to owner
        env.storage()
            .instance()
            .set(&DataKey::AccessRights(nft_id, owner.clone()), &true);

        // Record completion so the same course cannot be minted twice
        env.storage().instance().set(&completion_key, &nft_id);

        env.storage()
            .instance()
            .set(&nft_id_key, &(nft_id + 1));

        env.events().publish(
            (symbol_short!("nft"), symbol_short!("completion")),
            (nft_id, course_id, owner),
        );

        nft_id
    }

    pub fn get_completion_nft(env: Env, owner: Address, course_id: Symbol) -> Option<u32> {
        env.storage()
            .instance()
            .get(&DataKey::CompletionNFT(owner, course_id))
    }

    /// Cross-contract eligibility check used by the scholarship contract.
    /// Only whitelisted callers may query eligibility.
    pub fn check_eligibility(env: Env, caller: Address, owner: Address, course_id: Symbol) -> bool {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);
        env.storage()
            .instance()
            .has(&DataKey::CompletionNFT(owner, course_id))
    }

    pub fn transfer_nft(env: Env, from: Address, to: Address, nft_id: u32) {
        from.require_auth();

        let owner_key = DataKey::NFTOwner(nft_id);
        let current_owner: Address = env
            .storage()
            .instance()
            .get(&owner_key)
            .expect("NFT not found");
        assert!(current_owner == from, "Not NFT owner");

        // Update owner
        env.storage().instance().set(&owner_key, &to);

        // Update metadata
        let metadata_key = DataKey::NFTMetadata(nft_id);
        let mut metadata: NFTMetadata = env
            .storage()
            .instance()
            .get(&metadata_key)
            .expect("Metadata not found");
        metadata.owner = to.clone();
        env.storage().instance().set(&metadata_key, &metadata);

        // Update owner's NFT list
        let from_key = DataKey::CourseNFTs(from.clone());
        if let Some(mut nfts) = env.storage().instance().get::<DataKey, Vec<u32>>(&from_key) {
            if let Some(pos) = nfts.iter().position(|&id| id == nft_id) {
                nfts.remove(pos as u32);
                env.storage().instance().set(&from_key, &nfts);
            }
        }

        let to_key = DataKey::CourseNFTs(to.clone());
        let mut to_nfts: Vec<u32> = env
            .storage()
            .instance()
            .get(&to_key)
            .unwrap_or_else(|| Vec::new(&env));
        to_nfts.push_back(nft_id);
        env.storage().instance().set(&to_key, &to_nfts);

        // Grant access to new owner
        env.storage()
            .instance()
            .set(&DataKey::AccessRights(nft_id, to.clone()), &true);

        env.events().publish(
            (symbol_short!("nft"), symbol_short!("transferred")),
            (nft_id, from, to),
        );
    }

    pub fn grant_access(env: Env, nft_owner: Address, nft_id: u32, holder: Address) {
        nft_owner.require_auth();

        let owner_key = DataKey::NFTOwner(nft_id);
        let current_owner: Address = env
            .storage()
            .instance()
            .get(&owner_key)
            .expect("NFT not found");
        assert!(current_owner == nft_owner, "Not NFT owner");

        env.storage()
            .instance()
            .set(&DataKey::AccessRights(nft_id, holder.clone()), &true);

        env.events().publish(
            (symbol_short!("nft"), symbol_short!("access_granted")),
            (nft_id, holder),
        );
    }

    pub fn revoke_access(env: Env, nft_owner: Address, nft_id: u32, holder: Address) {
        nft_owner.require_auth();

        let owner_key = DataKey::NFTOwner(nft_id);
        let current_owner: Address = env
            .storage()
            .instance()
            .get(&owner_key)
            .expect("NFT not found");
        assert!(current_owner == nft_owner, "Not NFT owner");

        env.storage()
            .instance()
            .remove(&DataKey::AccessRights(nft_id, holder.clone()));

        env.events().publish(
            (symbol_short!("nft"), symbol_short!("access_revoked")),
            (nft_id, holder),
        );
    }

    pub fn has_access(env: Env, nft_id: u32, holder: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::AccessRights(nft_id, holder.clone()))
            .unwrap_or(false)
    }

    /// Cross-contract access check. Only whitelisted callers may query access.
    pub fn check_access(env: Env, caller: Address, nft_id: u32, holder: Address) -> bool {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);
        env.storage()
            .instance()
            .get(&DataKey::AccessRights(nft_id, holder))
            .unwrap_or(false)
    }

    pub fn get_nft_metadata(env: Env, nft_id: u32) -> Option<NFTMetadata> {
        env.storage()
            .instance()
            .get(&DataKey::NFTMetadata(nft_id))
    }

    pub fn get_nft_owner(env: Env, nft_id: u32) -> Option<Address> {
        env.storage()
            .instance()
            .get(&DataKey::NFTOwner(nft_id))
    }

    pub fn get_owner_nfts(env: Env, owner: Address) -> Vec<u32> {
        env.storage()
            .instance()
            .get(&DataKey::CourseNFTs(owner))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_royalty_info(env: Env, nft_id: u32) -> Option<(Address, u32)> {
        let recipient: Option<Address> = env
            .storage()
            .instance()
            .get(&DataKey::RoyaltyRecipient(nft_id));
        let basis: Option<u32> = env
            .storage()
            .instance()
            .get(&DataKey::RoyaltyBasis(nft_id));

        match (recipient, basis) {
            (Some(r), Some(b)) => Some((r, b)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod test;

#[cfg(test)]
mod security_audit_test {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::Env;

    fn setup(env: &Env) -> (Address, NFTContractClient<'_>) {
        env.mock_all_auths();
        let admin = Address::generate(env);
        let contract_id = env.register_contract(None, NFTContract);
        let client = NFTContractClient::new(env, &contract_id);
        client.initialize(&admin);
        (admin, client)
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn unauthorized_caller_rejected_on_mint_course_nft() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let attacker = Address::generate(&env);
        let owner = Address::generate(&env);
        let instructor = Address::generate(&env);
        client.mint_course_nft(
            &attacker,
            &owner,
            &Symbol::new(&env, "course"),
            &String::from_str(&env, "Course"),
            &instructor,
            &100_i128,
            &500_u32,
        );
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn unauthorized_caller_rejected_on_mint_completion_nft() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let attacker = Address::generate(&env);
        let owner = Address::generate(&env);
        client.mint_completion_nft(
            &attacker,
            &owner,
            &Symbol::new(&env, "course"),
            &String::from_str(&env, "Course"),
        );
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn unauthorized_caller_rejected_on_check_eligibility() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let attacker = Address::generate(&env);
        let owner = Address::generate(&env);
        client.check_eligibility(&attacker, &owner, &Symbol::new(&env, "course"));
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn unauthorized_caller_rejected_on_check_access() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let attacker = Address::generate(&env);
        let holder = Address::generate(&env);
        client.check_access(&attacker, &1_u32, &holder);
    }

    #[test]
    fn whitelisted_caller_is_accepted() {
        let env = Env::default();
        let (admin, client) = setup(&env);
        let governance = Address::generate(&env);
        client.set_governance(&admin, &governance);
        let mut whitelist: Vec<Address> = Vec::new(&env);
        whitelist.push_back(governance.clone());
        client.update_caller_whitelist(&governance, &whitelist);

        let owner = Address::generate(&env);
        let instructor = Address::generate(&env);
        let nft_id = client.mint_course_nft(
            &governance,
            &owner,
            &Symbol::new(&env, "course"),
            &String::from_str(&env, "Course"),
            &instructor,
            &100_i128,
            &500_u32,
        );
        assert_eq!(nft_id, 0);
        assert!(client.check_access(&governance, &nft_id, &owner));
    }

    #[test]
    #[should_panic(expected = "Only governance can update whitelist")]
    fn whitelist_update_requires_governance() {
        let env = Env::default();
        let (admin, client) = setup(&env);
        let governance = Address::generate(&env);
        client.set_governance(&admin, &governance);
        let attacker = Address::generate(&env);
        let whitelist: Vec<Address> = Vec::new(&env);
        client.update_caller_whitelist(&attacker, &whitelist);
    }
}
