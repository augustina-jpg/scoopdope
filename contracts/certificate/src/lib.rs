#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, String, Symbol,
};

// =============================================================================
// Storage keys
// =============================================================================

#[contracttype]
pub enum DataKey {
    Admin,
    Certificate(u64),                    // id → CertificateRecord
    OwnerCertificates(Address),          // owner → Vec<u64>
    NextId,                              // u64 counter
    Revocation(u64),                     // id → RevocationRecord
    Revoked(u64),                        // id → bool revocation flag
    CallerWhitelist,                     // Vec<Address> of authorised cross-contract callers
    Governance,                          // Address of the governance contract
}

// =============================================================================
// Types
// =============================================================================

#[contracttype]
#[derive(Clone)]
pub struct CertificateRecord {
    pub id: u64,
    pub owner: Address,
    pub course_id: Symbol,
    pub metadata_url: String,
    pub issued_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct RevocationRecord {
    pub certificate_id: u64,
    pub revoked_at: u64,
    pub reason: String,
}

// =============================================================================
// Events
// =============================================================================

const MINT: Symbol = symbol_short!("mint");
const REVOKE: Symbol = symbol_short!("revoke");

// =============================================================================
// Contract
// =============================================================================

#[contract]
pub struct CertificateContract;

#[contractimpl]
impl CertificateContract {
    // -------------------------------------------------------------------------
    // Admin
    // -------------------------------------------------------------------------

    pub fn initialize(env: Env, admin: Address, governance: Address, allowed_callers: soroban_sdk::Vec<Address>) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Governance, &governance);
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &allowed_callers);
        env.storage().instance().set(&DataKey::NextId, &1_u64);
    }

    pub fn get_admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn get_caller_whitelist(env: Env) -> soroban_sdk::Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| soroban_sdk::vec![&env])
    }

    /// Update the cross-contract caller whitelist. Only the governance contract
    /// may call this function.
    pub fn set_caller_whitelist(
        env: Env,
        caller: Address,
        allowed_callers: soroban_sdk::Vec<Address>,
    ) {
        caller.require_auth();
        let governance: Address = env.storage().instance().get(&DataKey::Governance).unwrap();
        assert!(caller == governance, "Only governance can update whitelist");
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &allowed_callers);
    }

    /// Cross-contract entry point used by the scholarship contract to verify
    /// certificate eligibility. Only whitelisted callers are permitted.
    pub fn verify_eligibility(env: Env, caller: Address, cert_id: u64) -> bool {
        caller.require_auth();
        let allowed_callers: soroban_sdk::Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| soroban_sdk::vec![&env]);
        assert!(
            allowed_callers.contains(&caller),
            "Caller not authorised"
        );
        Self::is_valid(env, cert_id)
    }

    // -------------------------------------------------------------------------
    // Minting (admin only)
    // -------------------------------------------------------------------------

    pub fn mint_certificate(
        env: Env,
        admin: Address,
        recipient: Address,
        course_id: Symbol,
        metadata_url: String,
    ) -> u64 {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can mint");

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap();
        let cert = CertificateRecord {
            id,
            owner: recipient.clone(),
            course_id: course_id.clone(),
            metadata_url,
            issued_at: env.ledger().timestamp(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::Certificate(id), &cert);

        // Add to owner's certificate list
        let owner_key = DataKey::OwnerCertificates(recipient.clone());
        let mut certs: soroban_sdk::Vec<u64> = env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or_else(|| soroban_sdk::vec![&env]);
        certs.push_back(id);
        env.storage().persistent().set(&owner_key, &certs);

        // Increment counter
        env.storage()
            .instance()
            .set(&DataKey::NextId, &(id + 1));

        env.events()
            .publish((MINT, symbol_short!("to"), recipient), (id, course_id));

        #[cfg(test)]
        Self::assert_invariants(&env);

        id
    }

    // -------------------------------------------------------------------------
    // Reading
    // -------------------------------------------------------------------------

    pub fn get_certificate(env: Env, id: u64) -> Option<CertificateRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Certificate(id))
    }

    pub fn get_certificates_by_owner(env: Env, owner: Address) -> soroban_sdk::Vec<CertificateRecord> {
        let owner_key = DataKey::OwnerCertificates(owner.clone());
        let ids: soroban_sdk::Vec<u64> = match env.storage().persistent().get(&owner_key) {
            Some(i) => i,
            None => return soroban_sdk::vec![&env],
        };

        let mut results = soroban_sdk::vec![&env];
        for id in ids.iter() {
            if let Some(cert) = env.storage().persistent().get(&DataKey::Certificate(id)) {
                results.push_back(cert);
            }
        }
        results
    }

    // -------------------------------------------------------------------------
    // Revocation (admin only)
    // -------------------------------------------------------------------------

    pub fn revoke_certificate(env: Env, admin: Address, cert_id: u64, reason: String) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can revoke");
        assert!(
            env.storage()
                .persistent()
                .has(&DataKey::Certificate(cert_id)),
            "Certificate not found"
        );
        assert!(
            !env.storage()
                .persistent()
                .has(&DataKey::Revocation(cert_id)),
            "Certificate already revoked"
        );

        let revocation = RevocationRecord {
            certificate_id: cert_id,
            revoked_at: env.ledger().timestamp(),
            reason: reason.clone(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::Revocation(cert_id), &revocation);
        env.storage()
            .persistent()
            .set(&DataKey::Revoked(cert_id), &true);

        env.events()
            .publish((REVOKE, symbol_short!("cert_id")), (cert_id, reason));

        #[cfg(test)]
        Self::assert_invariants(&env);
    }

    pub fn is_revoked(env: Env, cert_id: u64) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Revoked(cert_id))
            .unwrap_or(false)
    }

    pub fn is_valid(env: Env, cert_id: u64) -> bool {
        if !env
            .storage()
            .persistent()
            .has(&DataKey::Certificate(cert_id))
        {
            return false;
        }
        !env.storage()
            .persistent()
            .get::<DataKey, bool>(&DataKey::Revoked(cert_id))
            .unwrap_or(false)
    }

    pub fn get_revocation(env: Env, cert_id: u64) -> Option<RevocationRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Revocation(cert_id))
    }

    // -------------------------------------------------------------------------
    // Transfer (soulbound — panics)
    // -------------------------------------------------------------------------

    pub fn transfer(_env: Env, _from: Address, _to: Address, _id: u64) {
        panic!("soulbound");
    }

    // -------------------------------------------------------------------------
    // Invariants (test-only)
    // -------------------------------------------------------------------------

    #[cfg(test)]
    fn assert_invariants(env: &Env) {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1);

        let mut seen_ids = soroban_sdk::vec![env];
        for id in 1..next_id {
            if let Some(cert) = env
                .storage()
                .persistent()
                .get::<DataKey, CertificateRecord>(&DataKey::Certificate(id))
            {
                assert_eq!(cert.id, id, "Certificate id does not match storage key");
                assert!(
                    !seen_ids.contains(cert.id),
                    "Duplicate certificate id detected"
                );
                seen_ids.push_back(cert.id);
            }
        }
    }
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::{symbol_short, Env};

    fn setup() -> (Env, CertificateContractClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register_contract(None, CertificateContract);
        let client = CertificateContractClient::new(&env, &id);
        let admin = Address::generate(&env);
        let governance = Address::generate(&env);
        let allowed_callers = soroban_sdk::vec![&env, governance.clone()];
        client.initialize(&admin, &governance, &allowed_callers);
        (env, client, admin)
    }

    #[test]
    fn test_initialize_sets_admin() {
        let (_, client, admin) = setup();
        assert_eq!(client.get_admin(), admin);
    }

    #[test]
    #[should_panic(expected = "Already initialized")]
    fn test_double_initialize_panics() {
        let (env, client, admin) = setup();
        let governance = Address::generate(&env);
        let allowed_callers = soroban_sdk::vec![&env];
        client.initialize(&admin, &governance, &allowed_callers);
    }

    #[test]
    fn test_verify_eligibility_allows_whitelisted_caller() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let id = client.mint_certificate(&admin, &owner, &course, &url);

        let governance = client.get_caller_whitelist().get(0).unwrap();
        assert!(client.verify_eligibility(&governance, &id));
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn test_verify_eligibility_rejects_unauthorized_caller() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let id = client.mint_certificate(&admin, &owner, &course, &url);

        let attacker = Address::generate(&env);
        client.verify_eligibility(&attacker, &id);
    }

    #[test]
    fn test_set_caller_whitelist_by_governance() {
        let (env, client, _) = setup();
        let governance = client.get_caller_whitelist().get(0).unwrap();
        let new_caller = Address::generate(&env);
        let updated = soroban_sdk::vec![&env, governance.clone(), new_caller.clone()];

        client.set_caller_whitelist(&governance, &updated);
        let stored = client.get_caller_whitelist();
        assert_eq!(stored.len(), 2);
        assert!(stored.contains(&new_caller));
    }

    #[test]
    #[should_panic(expected = "Only governance can update whitelist")]
    fn test_set_caller_whitelist_requires_governance() {
        let (env, client, admin) = setup();
        let attacker = Address::generate(&env);
        let updated = soroban_sdk::vec![&env, attacker.clone()];

        client.set_caller_whitelist(&admin, &updated);
    }

    #[test]
    fn test_mint_certificate() {
        let (env, client, admin) = setup();
        let recipient = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert/1");

        let id = client.mint_certificate(&admin, &recipient, &course, &url);
        assert_eq!(id, 1);

        let cert = client.get_certificate(&id).unwrap();
        assert_eq!(cert.owner, recipient);
        assert_eq!(cert.course_id, course);
        assert_eq!(cert.id, 1);
    }

    #[test]
    fn test_mint_increments_id() {
        let (env, client, admin) = setup();
        let recipient = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");

        let id1 = client.mint_certificate(&admin, &recipient, &course, &url);
        let id2 = client.mint_certificate(&admin, &recipient, &course, &url);
        assert_eq!(id1, 1);
        assert_eq!(id2, 2);
    }

    #[test]
    #[should_panic(expected = "Only admin can mint")]
    fn test_non_admin_cannot_mint() {
        let (env, client, _) = setup();
        let rando = Address::generate(&env);
        let recipient = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        client.mint_certificate(&rando, &recipient, &course, &url);
    }

    #[test]
    fn test_get_certificates_by_owner() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course1 = symbol_short!("RUST101");
        let course2 = symbol_short!("SOL201");
        let url = String::from_str(&env, "https://example.com/cert");

        client.mint_certificate(&admin, &owner, &course1, &url);
        client.mint_certificate(&admin, &owner, &course2, &url);

        let certs = client.get_certificates_by_owner(&owner);
        assert_eq!(certs.len(), 2);
        assert_eq!(certs.get(0).unwrap().course_id, course1);
        assert_eq!(certs.get(1).unwrap().course_id, course2);
    }

    #[test]
    fn test_get_certificates_by_owner_empty() {
        let (env, client, _) = setup();
        let owner = Address::generate(&env);
        let certs = client.get_certificates_by_owner(&owner);
        assert_eq!(certs.len(), 0);
    }

    #[test]
    #[should_panic(expected = "soulbound")]
    fn test_transfer_panics() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let other = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        client.transfer(&owner, &other, &id);
    }

    #[test]
    fn test_revoke_certificate() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let reason = String::from_str(&env, "Academic misconduct");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        assert!(!client.is_revoked(&id));
        assert!(client.is_valid(&id));

        client.revoke_certificate(&admin, &id, &reason);
        assert!(client.is_revoked(&id));
        assert!(!client.is_valid(&id));

        let revocation = client.get_revocation(&id).unwrap();
        assert_eq!(revocation.certificate_id, id);
        assert_eq!(revocation.reason, reason);
    }

    #[test]
    fn test_is_valid_for_issued_certificate() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        assert!(client.is_valid(&id));
    }

    #[test]
    fn test_is_valid_false_for_missing_certificate() {
        let (_, client, _) = setup();
        assert!(!client.is_valid(&999));
    }

    #[test]
    #[should_panic(expected = "Only admin can revoke")]
    fn test_non_admin_cannot_revoke() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let rando = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let reason = String::from_str(&env, "Test");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        client.revoke_certificate(&rando, &id, &reason);
    }

    #[test]
    #[should_panic(expected = "Certificate not found")]
    fn test_revoke_nonexistent_certificate_panics() {
        let (env, client, admin) = setup();
        let reason = String::from_str(&env, "Test");
        client.revoke_certificate(&admin, &999, &reason);
    }

    #[test]
    #[should_panic(expected = "Certificate already revoked")]
    fn test_revoke_twice_panics() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let reason = String::from_str(&env, "Test");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        client.revoke_certificate(&admin, &id, &reason);
        client.revoke_certificate(&admin, &id, &reason);
    }

    #[test]
    #[should_panic(expected = "Certificate id does not match storage key")]
    fn test_assert_invariants_detects_duplicate_id() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");

        let id = client.mint_certificate(&admin, &owner, &course, &url);

        // Inject a record whose id duplicates the existing certificate id.
        let duplicate = CertificateRecord {
            id,
            owner: owner.clone(),
            course_id: course.clone(),
            metadata_url: url.clone(),
            issued_at: env.ledger().timestamp(),
        };
        env.as_contract(&client.address, || {
            env.storage()
                .persistent()
                .set(&DataKey::Certificate(id + 1), &duplicate);
            CertificateContract::assert_invariants(&env);
        });
    }

    #[test]
    fn test_verify_eligibility_snapshot_revoked_certificate() {
        let (env, client, admin) = setup();
        let owner = Address::generate(&env);
        let course = symbol_short!("RUST101");
        let url = String::from_str(&env, "https://example.com/cert");
        let reason = String::from_str(&env, "Revoked");

        let id = client.mint_certificate(&admin, &owner, &course, &url);
        let governance = client.get_caller_whitelist().get(0).unwrap();
        assert!(client.verify_eligibility(&governance, &id));

        client.revoke_certificate(&admin, &id, &reason);
        assert!(!client.verify_eligibility(&governance, &id));
    }
}
