use soroban_sdk::{contracttype, Address, Env};

/// Storage keys for the token restriction contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Per-period transfer cap enforced on all transfers.
    TransferCap,
    /// Current period transfer usage per account.
    PeriodUsage(Address),
    /// Governance-approved vesting contract whitelist with elevated cap.
    VestingException(Address),
    /// Elevated transfer cap granted to whitelisted vesting contracts.
    VestingCap,
    /// Governance address authorized to manage the vesting whitelist.
    Governance,
}

/// Returns the configured per-period transfer cap.
pub fn get_transfer_cap(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TransferCap)
        .unwrap_or(0)
}

/// Sets the per-period transfer cap.
pub fn set_transfer_cap(env: &Env, cap: i128) {
    env.storage().instance().set(&DataKey::TransferCap, &cap);
}

/// Returns the transfer usage for an account in the current period.
pub fn get_period_usage(env: &Env, account: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::PeriodUsage(account.clone()))
        .unwrap_or(0)
}

/// Sets the transfer usage for an account in the current period.
pub fn set_period_usage(env: &Env, account: &Address, usage: i128) {
    env.storage()
        .persistent()
        .set(&DataKey::PeriodUsage(account.clone()), &usage);
}

/// Returns the governance address authorized to manage vesting exceptions.
pub fn get_governance(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Governance)
}

/// Sets the governance address authorized to manage vesting exceptions.
pub fn set_governance(env: &Env, governance: &Address) {
    env.storage().instance().set(&DataKey::Governance, governance);
}

/// Returns the elevated cap granted to whitelisted vesting contracts.
pub fn get_vesting_cap(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::VestingCap)
        .unwrap_or(0)
}

/// Sets the elevated cap granted to whitelisted vesting contracts.
pub fn set_vesting_cap(env: &Env, cap: i128) {
    env.storage().instance().set(&DataKey::VestingCap, &cap);
}

/// Returns whether an address is a governance-approved vesting exception.
pub fn is_vesting_exception(env: &Env, address: &Address) -> bool {
    env.storage()
        .persistent()
        .get(&DataKey::VestingException(address.clone()))
        .unwrap_or(false)
}

/// Adds a governance-approved vesting exception.
pub fn add_vesting_exception(env: &Env, address: &Address) {
    env.storage()
        .persistent()
        .set(&DataKey::VestingException(address.clone()), &true);
}

/// Removes a governance-approved vesting exception.
pub fn remove_vesting_exception(env: &Env, address: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::VestingException(address.clone()));
}

/// Returns the effective transfer cap for a given sender.
///
/// Whitelisted vesting contracts receive the elevated vesting cap; all other
/// senders are subject to the standard per-period transfer cap.
pub fn get_effective_cap(env: &Env, from: &Address) -> i128 {
    if is_vesting_exception(env, from) {
        get_vesting_cap(env)
    } else {
        get_transfer_cap(env)
    }
}

/// Enforces the transfer restriction guard on a transfer.
///
/// This must be called on every transfer path, including vesting releases.
/// Panics if the transfer would exceed the effective cap for the sender.
pub fn check_transfer(env: &Env, from: &Address, _to: &Address, amount: i128) {
    let cap = get_effective_cap(env, from);
    let usage = get_period_usage(env, from);
    let new_usage = usage.checked_add(amount).expect("transfer usage overflow");
    if new_usage > cap {
        panic!("transfer cap exceeded");
    }
    set_period_usage(env, from, new_usage);
}
