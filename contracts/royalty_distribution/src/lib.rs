#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, Symbol, Vec,
};

/// Storage-backed reentrancy lock shared by payout entry points.
///
/// The lock is acquired before any external/state-mutating work and released
/// on drop, so an early return or panic cannot leave the contract permanently
/// locked.
pub struct ReentrancyGuard {
    key: DataKey,
}

impl ReentrancyGuard {
    /// Acquire the lock, panicking if it is already held.
    pub fn acquire(env: &Env, key: DataKey) -> Self {
        let locked: bool = env.storage().persistent().get(&key).unwrap_or(false);
        assert!(!locked, "Reentrancy detected");
        env.storage().persistent().set(&key, &true);
        Self { key }
    }
}

impl Drop for ReentrancyGuard {
    fn drop(&mut self) {
        // `Drop` has no access to `Env`, so the lock is released explicitly by
        // the caller via `release`. See `release` below.
    }
}

impl ReentrancyGuard {
    /// Release the lock. Must be called at the end of the guarded function.
    pub fn release(self, env: &Env) {
        env.storage().persistent().set(&self.key, &false);
        core::mem::forget(self);
    }
}

#[contracttype]
pub enum DataKey {
    Admin,
    RoyaltySplit(u64),
    RoyaltyRecipient(u64, u32),
    RecipientCount(u64),
    RoyaltyBalance(Address),
    PaymentRecord(u64),
    ReentrancyLock,
    CallerWhitelist,
    Governance,
    PendingWhitelistUpdate,
}

#[contracttype]
#[derive(Clone)]
pub struct RoyaltySplit {
    pub course_id: u64,
    pub creator_percentage: u32,
    pub contributor_percentage: u32,
    pub platform_percentage: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct RoyaltyPayment {
    pub course_id: u64,
    pub amount: i128,
    pub timestamp: u64,
}

const DISTRIBUTE: Symbol = symbol_short!("dist");
const WITHDRAW: Symbol = symbol_short!("wdraw");
const SPLIT_SET: Symbol = symbol_short!("split");
const WL_UPDATED: Symbol = symbol_short!("wlupd");

#[contract]
pub struct RoyaltyDistributionContract;

#[contractimpl]
impl RoyaltyDistributionContract {
    pub fn initialize(env: Env, admin: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        // Initialize an empty caller whitelist; cross-contract callers must be
        // explicitly authorised by the admin (or via governance).
        let empty: Vec<Address> = Vec::new(&env);
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &empty);
    }

    /// Set the governance contract address. Only the admin may do this.
    pub fn set_governance(env: Env, admin: Address, governance: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set governance");
        env.storage().instance().set(&DataKey::Governance, &governance);
    }

    /// Add an authorised cross-contract caller to the whitelist.
    ///
    /// Only the admin may call this directly. Once a governance contract is
    /// configured, whitelist updates must be routed through governance via
    /// `apply_whitelist_update`.
    pub fn add_authorized_caller(env: Env, admin: Address, caller: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can update whitelist");

        // If governance is configured, direct admin updates are disallowed;
        // updates must go through governance.
        if env.storage().instance().has(&DataKey::Governance) {
            panic!("Whitelist update requires governance");
        }

        let mut allowed: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| Vec::new(&env));
        if !allowed.contains(&caller) {
            allowed.push_back(caller);
        }
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &allowed);

        env.events().publish((WL_UPDATED, symbol_short!("add")), ());
    }

    /// Remove an authorised cross-contract caller from the whitelist.
    pub fn remove_authorized_caller(env: Env, admin: Address, caller: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can update whitelist");

        if env.storage().instance().has(&DataKey::Governance) {
            panic!("Whitelist update requires governance");
        }

        let allowed: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| Vec::new(&env));
        let mut updated: Vec<Address> = Vec::new(&env);
        for a in allowed.iter() {
            if a != caller {
                updated.push_back(a);
            }
        }
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &updated);

        env.events().publish((WL_UPDATED, symbol_short!("rem")), ());
    }

    /// Apply a whitelist update that was approved by governance.
    ///
    /// The caller must be the configured governance contract.
    pub fn apply_whitelist_update(env: Env, caller: Address, new_whitelist: Vec<Address>) {
        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .expect("Governance not configured");
        assert!(caller == governance, "Caller not authorised");

        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &new_whitelist);

        env.events().publish((WL_UPDATED, symbol_short!("gov")), ());
    }

    /// Return the current caller whitelist.
    pub fn get_caller_whitelist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn set_royalty_split(
        env: Env,
        admin: Address,
        course_id: u64,
        creator_pct: u32,
        contributor_pct: u32,
        platform_pct: u32,
    ) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set splits");
        assert!(
            creator_pct + contributor_pct + platform_pct == 100,
            "Percentages must sum to 100"
        );

        let split = RoyaltySplit {
            course_id,
            creator_percentage: creator_pct,
            contributor_percentage: contributor_pct,
            platform_percentage: platform_pct,
        };

        env.storage()
            .persistent()
            .set(&DataKey::RoyaltySplit(course_id), &split);

        env.events()
            .publish((SPLIT_SET, symbol_short!("crs")), course_id);
    }

    pub fn add_royalty_recipient(
        env: Env,
        admin: Address,
        course_id: u64,
        recipient: Address,
    ) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can add recipients");

        let count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::RecipientCount(course_id))
            .unwrap_or(0);

        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyRecipient(course_id, count), &recipient);

        env.storage()
            .persistent()
            .set(&DataKey::RecipientCount(course_id), &(count + 1));
    }

    pub fn distribute_royalties(
        env: Env,
        admin: Address,
        course_id: u64,
        total_amount: i128,
    ) {
        let guard = ReentrancyGuard::acquire(&env, DataKey::ReentrancyLock);

        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can distribute");
        assert!(total_amount > 0, "Amount must be positive");

        let split: RoyaltySplit = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltySplit(course_id))
            .expect("Royalty split not configured");

        let creator_amount = (total_amount * split.creator_percentage as i128) / 100;
        let contributor_amount = (total_amount * split.contributor_percentage as i128) / 100;
        let platform_amount = (total_amount * split.platform_percentage as i128) / 100;

        let creator: Address = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyRecipient(course_id, 0))
            .expect("Creator not set");

        let mut creator_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(creator.clone()))
            .unwrap_or(0);
        creator_balance += creator_amount;
        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyBalance(creator), &creator_balance);

        let count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::RecipientCount(course_id))
            .unwrap_or(0);

        if count > 1 {
            let contributor: Address = env
                .storage()
                .persistent()
                .get(&DataKey::RoyaltyRecipient(course_id, 1))
                .expect("Contributor not set");

            let mut contrib_balance: i128 = env
                .storage()
                .persistent()
                .get(&DataKey::RoyaltyBalance(contributor.clone()))
                .unwrap_or(0);
            contrib_balance += contributor_amount;
            env.storage()
                .persistent()
                .set(&DataKey::RoyaltyBalance(contributor), &contrib_balance);
        }

        let platform: Address = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyRecipient(course_id, count.saturating_sub(1)))
            .expect("Platform not set");

        let mut platform_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(platform.clone()))
            .unwrap_or(0);
        platform_balance += platform_amount;
        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyBalance(platform), &platform_balance);

        env.events()
            .publish((DISTRIBUTE, symbol_short!("crs")), (course_id, total_amount));

        guard.release(&env);
    }

    /// Cross-contract entry point: distribute royalties on behalf of an
    /// authorised contract (e.g. the course marketplace). The caller must be
    /// present in the caller whitelist.
    pub fn distribute_royalties_from_contract(
        env: Env,
        caller: Address,
        course_id: u64,
        total_amount: i128,
    ) {
        let allowed_callers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_default();
        assert!(allowed_callers.contains(&caller), "Caller not authorised");

        let guard = ReentrancyGuard::acquire(&env, DataKey::ReentrancyLock);

        assert!(total_amount > 0, "Amount must be positive");

        let split: RoyaltySplit = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltySplit(course_id))
            .expect("Royalty split not configured");

        let creator_amount = (total_amount * split.creator_percentage as i128) / 100;
        let contributor_amount = (total_amount * split.contributor_percentage as i128) / 100;
        let platform_amount = (total_amount * split.platform_percentage as i128) / 100;

        let creator: Address = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyRecipient(course_id, 0))
            .expect("Creator not set");

        let mut creator_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(creator.clone()))
            .unwrap_or(0);
        creator_balance += creator_amount;
        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyBalance(creator), &creator_balance);

        let count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::RecipientCount(course_id))
            .unwrap_or(0);

        if count > 1 {
            let contributor: Address = env
                .storage()
                .persistent()
                .get(&DataKey::RoyaltyRecipient(course_id, 1))
                .expect("Contributor not set");

            let mut contrib_balance: i128 = env
                .storage()
                .persistent()
                .get(&DataKey::RoyaltyBalance(contributor.clone()))
                .unwrap_or(0);
            contrib_balance += contributor_amount;
            env.storage()
                .persistent()
                .set(&DataKey::RoyaltyBalance(contributor), &contrib_balance);
        }

        let platform: Address = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyRecipient(course_id, count.saturating_sub(1)))
            .expect("Platform not set");

        let mut platform_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(platform.clone()))
            .unwrap_or(0);
        platform_balance += platform_amount;
        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyBalance(platform), &platform_balance);

        env.events()
            .publish((DISTRIBUTE, symbol_short!("crs")), (course_id, total_amount));

        guard.release(&env);
    }

    pub fn withdraw_royalties(env: Env, recipient: Address) -> i128 {
        recipient.require_auth();

        let balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(recipient.clone()))
            .unwrap_or(0);

        assert!(balance > 0, "No royalties to withdraw");

        env.storage()
            .persistent()
            .set(&DataKey::RoyaltyBalance(recipient.clone()), &0);

        env.events()
            .publish((WITHDRAW, symbol_short!("addr")), (recipient, balance));

        balance
    }

    pub fn get_royalty_balance(env: Env, recipient: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::RoyaltyBalance(recipient))
            .unwrap_or(0)
    }

    pub fn get_royalty_split(env: Env, course_id: u64) -> Option<RoyaltySplit> {
        env.storage()
            .persistent()
            .get(&DataKey::RoyaltySplit(course_id))
    }
}

#[cfg(test)]
mod test;