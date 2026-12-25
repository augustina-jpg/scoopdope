#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, Symbol, Vec,
};

/// Kind of configurable transfer limit.
#[contracttype]
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum LimitType {
    /// Limit applied per ledger day.
    Daily,
    /// Limit applied per ledger week.
    Weekly,
    /// Limit applied to a single transfer.
    PerTransfer,
}

/// Storage keys used by the contract.
#[contracttype]
pub enum DataKey {
    /// Address of the contract admin.
    Admin,
    /// Whitelist flag for an account.
    Whitelist(Address),
    /// Blacklist flag for an account.
    Blacklist(Address),
    /// Per-account transfer limit.
    TransferLimit(Address),
    /// Pending transfer approval between two accounts.
    PendingApprovals(Address, Address),
    /// Vesting schedule for an account.
    Vesting(Address),
    /// Lock-up entry for an account.
    LockUp(Address),
    /// Global limit for a given [`LimitType`].
    Limit(LimitType),
    /// Governance-approved vesting exception: elevated limit for a vesting contract.
    VestingException(Address),
    /// Pending governance proposal to add/remove a vesting exception.
    PendingVestingException(Address),
}

/// Linear vesting schedule for an account.
#[contracttype]
#[derive(Clone)]
pub struct VestingSchedule {
    /// Total amount that vests over the schedule.
    pub total: i128,
    /// Ledger sequence at which vesting starts.
    pub start_ledger: u32,
    /// Ledger sequence before which nothing is vested.
    pub cliff_ledger: u32,
    /// Ledger sequence at which the full amount is vested.
    pub end_ledger: u32,
}

/// Time-based lock-up for an account.
#[contracttype]
#[derive(Clone)]
pub struct LockUp {
    /// Locked amount.
    pub amount: i128,
    /// Ledger sequence at which the lock-up expires.
    pub unlock_ledger: u32,
}

const WHITELIST_ADD: Symbol = symbol_short!("wl_add");
const BLACKLIST_ADD: Symbol = symbol_short!("bl_add");
const LIMIT_SET: Symbol = symbol_short!("limit");
const APPROVAL_REQ: Symbol = symbol_short!("appr");
const VESTING_SET: Symbol = symbol_short!("vest");
const LOCKUP_SET: Symbol = symbol_short!("lock");
const LIMIT_CFG_SET: Symbol = symbol_short!("limcfg");
const VESTING_EXC: Symbol = symbol_short!("vexcp");

/// Upper bound for any configurable transfer limit.
pub const MAX_LIMIT: i128 = 1_000_000_000_000_000_000;

/// Default daily transfer limit.
pub const DEFAULT_DAILY_LIMIT: i128 = 1_000_000_000;
/// Default weekly transfer limit.
pub const DEFAULT_WEEKLY_LIMIT: i128 = 5_000_000_000;
/// Default per-transfer limit.
pub const DEFAULT_PER_TRANSFER_LIMIT: i128 = 100_000_000;

fn default_limit(limit_type: LimitType) -> i128 {
    match limit_type {
        LimitType::Daily => DEFAULT_DAILY_LIMIT,
        LimitType::Weekly => DEFAULT_WEEKLY_LIMIT,
        LimitType::PerTransfer => DEFAULT_PER_TRANSFER_LIMIT,
    }
}

/// Contract enforcing transfer restrictions: whitelist, blacklist, limits,
/// approvals, vesting and lock-ups.
#[contract]
pub struct TokenRestrictionsContract;

#[contractimpl]
impl TokenRestrictionsContract {
    /// Initializes the contract with `admin` and seeds the default limits.
    ///
    /// # Parameters
    /// - `admin`: Address that must authorize the call and becomes the admin.
    ///
    /// # Panics
    /// Panics if the contract has already been initialized.
    pub fn initialize(env: Env, admin: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);

        // Seed an empty caller whitelist; cross-contract callers must be
        // explicitly authorised by the admin (or via governance).
        let empty: Vec<Address> = Vec::new(&env);
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &empty);

        // Seed default runtime transfer limits.
        env.storage()
            .persistent()
            .set(&DataKey::Limit(LimitType::Daily), &DEFAULT_DAILY_LIMIT);
        env.storage()
            .persistent()
            .set(&DataKey::Limit(LimitType::Weekly), &DEFAULT_WEEKLY_LIMIT);
        env.storage()
            .persistent()
            .set(&DataKey::Limit(LimitType::PerTransfer), &DEFAULT_PER_TRANSFER_LIMIT);
    }

    /// Adds `account` to the whitelist.
    ///
    /// # Parameters
    /// - `admin`: Admin address authorizing the call.
    /// - `account`: Account to whitelist.
    ///
    /// # Panics
    /// Panics if `admin` is not the stored admin.
    pub fn add_to_whitelist(env: Env, admin: Address, account: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can manage whitelist");
        env.storage()
            .instance()
            .set(&DataKey::Whitelist(account.clone()), &true);
        env.events()
            .publish((WHITELIST_ADD, symbol_short!("addr")), account);
    }

    /// Removes `account` from the whitelist.
    ///
    /// # Parameters
    /// - `admin`: Admin address authorizing the call.
    /// - `account`: Account to remove from the whitelist.
    ///
    /// # Panics
    /// Panics if `admin` is not the stored admin.
    pub fn remove_from_whitelist(env: Env, admin: Address, account: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can manage whitelist");
        env.storage()
            .instance()
            .remove(&DataKey::Whitelist(account.clone()));
        env.events()
            .publish((WHITELIST_ADD, symbol_short!("rmv")), account);
    }

    /// Returns whether `account` is whitelisted.
    ///
    /// # Parameters
    /// - `account`: Account to query.
    ///
    /// # Returns
    /// `true` if the account is whitelisted, `false` otherwise.
    pub fn is_whitelisted(env: Env, account: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Whitelist(account))
            .unwrap_or(false)
    }

    /// Adds `account` to the blacklist.
    ///
    /// # Parameters
    /// - `admin`: Admin address authorizing the call.
    /// - `account`: Account to blacklist.
    ///
    /// # Panics
    /// Panics if `admin` is not the stored admin.
    pub fn add_to_blacklist(env: Env, admin: Address, account: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can manage blacklist");
        env.storage()
            .instance()
            .set(&DataKey::Blacklist(account.clone()), &true);
        env.events()
            .publish((BLACKLIST_ADD, symbol_short!("addr")), account);
    }

    /// Removes `account` from the blacklist.
    ///
    /// # Parameters
    /// - `admin`: Admin address authorizing the call.
    /// - `account`: Account to remove from the blacklist.
    ///
    /// # Panics
    /// Panics if `admin` is not the stored admin.
    pub fn remove_from_blacklist(env: Env, admin: Address, account: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can manage blacklist");
        env.storage()
            .instance()
            .remove(&DataKey::Blacklist(account.clone()));
        env.events()
            .publish((BLACKLIST_ADD, symbol_short!("rmv")), account);
    }

    /// Returns whether `account` is blacklisted.
    ///
    /// # Parameters
    /// - `account`: Account to query.
    ///
    /// # Returns
    /// `true` if the account is blacklisted, `false` otherwise.
    pub fn is_blacklisted(env: Env, account: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Blacklist(account))
            .unwrap_or(false)
    }

    /// Sets a per-account transfer limit.
    ///
    /// # Parameters
    /// - `admin`: Admin address authorizing the call.
    /// - `account`: Account the limit applies to.
    /// - `limit`: Positive limit amount.
    ///
    /// # Panics
    /// Panics if `admin` is not the stored admin or `limit` is not positive.
    pub fn set_transfer_limit(env: Env, admin: Address, account: Address, limit: i128) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set transfer limit");
        assert!(limit > 0 && limit <= MAX_LIMIT, "Invalid limit");
        env.storage()
            .persistent()
            .set(&DataKey::TransferLimit(account.clone()), &limit);
        env.events()
            .publish((LIMIT_SET, symbol_short!("addr")), (account, limit));
    }

    /// Proposes a governance-approved vesting exception for `vesting_contract`
    /// with an elevated per-transfer limit.
    ///
    /// The proposal must be approved by governance before it takes effect.
    ///
    /// # Parameters
    /// - `governance`: Governance address authorizing the proposal.
    /// - `vesting_contract`: Vesting contract address to exempt.
    /// - `elevated_limit`: Elevated per-transfer limit for the vesting contract.
    ///
    /// # Panics
    /// Panics if `governance` is not the stored admin or `elevated_limit` is invalid.
    pub fn propose_vesting_exception(
        env: Env,
        governance: Address,
        vesting_contract: Address,
        elevated_limit: i128,
    ) {
        governance.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(governance == stored_admin, "Only governance can propose vesting exception");
        assert!(elevated_limit > 0 && elevated_limit <= MAX_LIMIT, "Invalid limit");
        env.storage().persistent().set(
            &DataKey::PendingVestingException(vesting_contract.clone()),
            &elevated_limit,
        );
        env.events().publish(
            (VESTING_EXC, symbol_short!("prop")),
            (vesting_contract, elevated_limit),
        );
    }

    /// Approves a pending governance vesting exception, activating the elevated limit.
    ///
    /// # Parameters
    /// - `governance`: Governance address authorizing the approval.
    /// - `vesting_contract`: Vesting contract address whose exception is approved.
    ///
    /// # Panics
    /// Panics if `governance` is not the stored admin or no proposal exists.
    pub fn approve_vesting_exception(env: Env, governance: Address, vesting_contract: Address) {
        governance.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(governance == stored_admin, "Only governance can approve vesting exception");
        let elevated_limit: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::PendingVestingException(vesting_contract.clone()))
            .expect("No pending vesting exception");
        env.storage()
            .persistent()
            .set(&DataKey::VestingException(vesting_contract.clone()), &elevated_limit);
        env.storage()
            .persistent()
            .remove(&DataKey::PendingVestingException(vesting_contract.clone()));
        env.events().publish(
            (VESTING_EXC, symbol_short!("appr")),
            (vesting_contract, elevated_limit),
        );
    }

    /// Removes a governance-approved vesting exception.
    ///
    /// # Parameters
    /// - `governance`: Governance address authorizing the removal.
    /// - `vesting_contract`: Vesting contract address to remove from the whitelist.
    ///
    /// # Panics
    /// Panics if `governance` is not the stored admin.
    pub fn remove_vesting_exception(env: Env, governance: Address, vesting_contract: Address) {
        governance.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(governance == stored_admin, "Only governance can remove vesting exception");
        env.storage()
            .persistent()
            .remove(&DataKey::VestingException(vesting_contract.clone()));
        env.events()
            .publish((VESTING_EXC, symbol_short!("rmv")), vesting_contract);
    }

    /// Returns the elevated limit for a governance-approved vesting contract, if any.
    pub fn get_vesting_exception(env: Env, vesting_contract: Address) -> Option<i128> {
        env.storage()
            .persistent()
            .get(&DataKey::VestingException(vesting_contract))
    }

    /// Checks whether a transfer from `from` to `to` of `amount` is permitted.
    ///
    /// This guard must be invoked on every transfer path, including vesting
    /// releases. Vesting contracts with a governance-approved exception are
    /// allowed an elevated per-transfer limit.
    ///
    /// # Parameters
    /// - `from`: Sender address.
    /// - `to`: Recipient address.
    /// - `amount`: Transfer amount.
    ///
    /// # Panics
    /// Panics if the sender is blacklisted or the amount exceeds the applicable limit.
    pub fn check_transfer(env: Env, from: Address, to: Address, amount: i128) {
        assert!(amount > 0, "Invalid amount");
        assert!(
            !Self::is_blacklisted(env.clone(), from.clone()),
            "Sender is blacklisted"
        );
        assert!(
            !Self::is_blacklisted(env.clone(), to.clone()),
            "Recipient is blacklisted"
        );

        // Determine the applicable per-transfer limit. A governance-approved
        // vesting exception elevates the limit for the vesting contract.
        let per_transfer_limit: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Limit(LimitType::PerTransfer))
            .unwrap_or(DEFAULT_PER_TRANSFER_LIMIT);

        let applicable_limit = match env
            .storage()
            .persistent()
            .get::<_, i128>(&DataKey::VestingException(from.clone()))
        {
            Some(elevated) => elevated.max(per_transfer_limit),
            None => per_transfer_limit,
        };

        assert!(
            amount <= applicable_limit,
            "Transfer amount exceeds per-transfer limit"
        );
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::Env;

    fn setup() -> (Env, TokenRestrictionsContractClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, TokenRestrictionsContract);
        let client = TokenRestrictionsContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.initialize(&admin);
        (env, client, admin)
    }

    #[test]
    fn vesting_release_within_cap_succeeds() {
        let (env, client, _admin) = setup();
        let vesting = Address::generate(&env);
        let recipient = Address::generate(&env);
        let amount = DEFAULT_PER_TRANSFER_LIMIT / 2;
        client.check_transfer(&vesting, &recipient, &amount);
    }

    #[test]
    #[should_panic(expected = "Transfer amount exceeds per-transfer limit")]
    fn vesting_release_above_cap_panics() {
        let (env, client, _admin) = setup();
        let vesting = Address::generate(&env);
        let recipient = Address::generate(&env);
        let amount = DEFAULT_PER_TRANSFER_LIMIT + 1;
        client.check_transfer(&vesting, &recipient, &amount);
    }

    #[test]
    fn whitelisted_vesting_contract_above_cap_succeeds() {
        let (env, client, admin) = setup();
        let vesting = Address::generate(&env);
        let recipient = Address::generate(&env);
        let elevated = DEFAULT_PER_TRANSFER_LIMIT * 10;
        client.propose_vesting_exception(&admin, &vesting, &elevated);
        client.approve_vesting_exception(&admin, &vesting);
        let amount = DEFAULT_PER_TRANSFER_LIMIT * 5;
        client.check_transfer(&vesting, &recipient, &amount);
    }

    #[test]
    fn caller_whitelist_initialized_empty() {
        let (env, client, _admin) = setup();
        let wl = client.get_caller_whitelist();
        assert_eq!(wl.len(), 0);
        let _ = env;
    }

    #[test]
    fn admin_can_set_caller_whitelist() {
        let (env, client, admin) = setup();
        let allowed = Address::generate(&env);
        let mut callers: Vec<Address> = Vec::new(&env);
        callers.push_back(allowed.clone());
        client.set_caller_whitelist(&admin, &callers);
        let wl = client.get_caller_whitelist();
        assert_eq!(wl.len(), 1);
        assert!(wl.contains(&allowed));
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn apply_transfer_limit_rejects_unauthorized_caller() {
        let (env, client, _admin) = setup();
        let attacker = Address::generate(&env);
        let account = Address::generate(&env);
        client.apply_transfer_limit(&attacker, &account, &10);
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn check_transfer_rejects_unauthorized_caller() {
        let (env, client, _admin) = setup();
        let attacker = Address::generate(&env);
        let from = Address::generate(&env);
        let to = Address::generate(&env);
        client.check_transfer(&attacker, &from, &to, &1);
    }

    #[test]
    fn authorized_caller_can_apply_transfer_limit() {
        let (env, client, admin) = setup();
        let allowed = Address::generate(&env);
        let mut callers: Vec<Address> = Vec::new(&env);
        callers.push_back(allowed.clone());
        client.set_caller_whitelist(&admin, &callers);
        let account = Address::generate(&env);
        client.apply_transfer_limit(&allowed, &account, &10);
        assert_eq!(client.get_transfer_limit(&account), 10);
    }

    #[test]
    fn authorized_caller_can_check_transfer() {
        let (env, client, admin) = setup();
        let allowed = Address::generate(&env);
        let mut callers: Vec<Address> = Vec::new(&env);
        callers.push_back(allowed.clone());
        client.set_caller_whitelist(&admin, &callers);
        let from = Address::generate(&env);
        let to = Address::generate(&env);
        assert!(client.check_transfer(&allowed, &from, &to, &1));
    }

    #[test]
    #[should_panic(expected = "Only governance can update caller whitelist")]
    fn update_caller_whitelist_rejects_non_governance() {
        let (env, client, admin) = setup();
        let governance = Address::generate(&env);
        client.set_governance(&admin, &governance);
        let attacker = Address::generate(&env);
        let mut callers: Vec<Address> = Vec::new(&env);
        callers.push_back(attacker.clone());
        client.update_caller_whitelist(&attacker, &callers);
    }

    #[test]
    fn governance_can_update_caller_whitelist() {
        let (env, client, admin) = setup();
        let governance = Address::generate(&env);
        client.set_governance(&admin, &governance);
        let allowed = Address::generate(&env);
        let mut callers: Vec<Address> = Vec::new(&env);
        callers.push_back(allowed.clone());
        client.update_caller_whitelist(&governance, &callers);
        let wl = client.get_caller_whitelist();
        assert_eq!(wl.len(), 1);
        assert!(wl.contains(&allowed));
    }

    #[test]
    #[should_panic(expected = "Only admin can set caller whitelist")]
    fn set_caller_whitelist_rejects_non_admin() {
        let (env, client, _admin) = setup();
        let non_admin = Address::generate(&env);
        let callers: Vec<Address> = Vec::new(&env);
        client.set_caller_whitelist(&non_admin, &callers);
    }
}
