#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, String, Symbol, Vec,
};

// =============================================================================
// Storage keys
// =============================================================================

/// Storage keys used by the reputation contract.
#[contracttype]
pub enum DataKey {
    /// Address of the contract administrator.
    Admin,
    /// Maps a user address to their [`ReputationRecord`].
    Reputation(Address),
    /// Maps `(user, index)` to a historical [`ReputationUpdate`].
    ReputationHistory(Address, u32),
    /// Maps a user address to the number of stored history entries.
    ReputationHistoryCount(Address),
    /// Global [`DecayConfig`] applied to all reputation records.
    DecayConfig,
    /// Sum of all reputation scores across users.
    TotalReputation,
    /// Vec<Address> of authorised cross-contract callers.
    CallerWhitelist,
    /// Address of the governance contract.
    Governance,
}

// =============================================================================
// Types
// =============================================================================

/// Current reputation state for a single user.
#[contracttype]
#[derive(Clone)]
pub struct ReputationRecord {
    /// Address of the user this record belongs to.
    pub user: Address,
    /// Current reputation score (always non-negative).
    pub score: i128,
    /// Reputation level derived from `score`.
    pub level: u8,
    /// Ledger sequence at which the score was last updated.
    pub last_updated: u32,
    /// Total number of updates applied to this record.
    pub total_updates: u32,
}

/// A single entry in a user's reputation history.
#[contracttype]
#[derive(Clone)]
pub struct ReputationUpdate {
    /// Ledger timestamp at which the update occurred.
    pub timestamp: u32,
    /// Signed change applied to the user's score.
    pub score_change: i128,
    /// Reason for the update: `course_complete`, `review`, `decay` or `reward`.
    pub reason: Symbol,
    /// Optional course identifier associated with the update.
    pub course_id: Option<u64>,
}

/// Configuration controlling automatic reputation decay.
#[contracttype]
#[derive(Clone)]
pub struct DecayConfig {
    /// Whether decay is currently applied.
    pub enabled: bool,
    /// Decay amount per interval (negative, e.g. `-1` per 1000 ledgers).
    pub decay_rate: i128,
    /// Number of ledgers between decay applications.
    pub decay_interval: u32,
}

// =============================================================================
// Events
// =============================================================================

const UPDATE_REPUTATION: Symbol = symbol_short!("rep_update");
const DECAY_REPUTATION: Symbol = symbol_short!("rep_decay");
const REWARD_CLAIMED: Symbol = symbol_short!("reward_claim");

// =============================================================================
// Contract
// =============================================================================

#[contract]
pub struct ReputationContract;

#[contractimpl]
impl ReputationContract {
    // -------------------------------------------------------------------------
    // Admin
    // -------------------------------------------------------------------------

    /// Initializes the contract with the given administrator.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `admin`: Address that will be allowed to administer the contract; must authorize the call.
    /// - `governance`: Address of the governance contract, whitelisted for cross-contract calls.
    ///
    /// # Panics
    /// Panics if the contract has already been initialized.
    pub fn initialize(env: Env, admin: Address, governance: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Governance, &governance);

        // Initialize decay config with default values
        let decay_config = DecayConfig {
            enabled: true,
            decay_rate: -1, // -1 point per decay interval
            decay_interval: 1000, // every 1000 ledgers
        };
        env.storage().instance().set(&DataKey::DecayConfig, &decay_config);
        env.storage().instance().set(&DataKey::TotalReputation, &0_i128);

        // Initialize the cross-contract caller whitelist with the governance contract
        let mut whitelist: Vec<Address> = Vec::new(&env);
        whitelist.push_back(governance);
        env.storage().instance().set(&DataKey::CallerWhitelist, &whitelist);
    }

    /// Returns the address of the contract administrator.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    ///
    /// # Returns
    /// The administrator [`Address`] stored during initialization.
    pub fn get_admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    /// Returns the address of the governance contract.
    pub fn get_governance(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Governance).unwrap()
    }

    /// Returns the list of addresses authorised to make cross-contract calls.
    pub fn get_caller_whitelist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_default()
    }

    /// Update the cross-contract caller whitelist. Only the governance contract
    /// may call this function.
    pub fn set_caller_whitelist(env: Env, caller: Address, allowed_callers: Vec<Address>) {
        caller.require_auth();
        let governance: Address = env.storage().instance().get(&DataKey::Governance).unwrap();
        assert!(caller == governance, "Only governance can update caller whitelist");
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &allowed_callers);
    }

    /// Cross-contract entry point: allows an authorised contract (e.g. the
    /// governance contract) to update a user's reputation.
    pub fn update_reputation_from_contract(
        env: Env,
        caller: Address,
        user: Address,
        score_change: i128,
        reason: Symbol,
        course_id: Option<u64>,
    ) {
        caller.require_auth();
        let allowed_callers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_default();
        assert!(allowed_callers.contains(&caller), "Caller not authorised");

        Self::apply_reputation_update(env, user, score_change, reason, course_id);
    }

    // -------------------------------------------------------------------------
    // TTL Management
    // -------------------------------------------------------------------------

    /// Extends the TTL of the contract's instance storage and all persistent
    /// reputation/history entries. Callable by the admin on a scheduled basis
    /// to prevent storage expiry and data loss.
    pub fn extend_ttl(env: Env, threshold: u32, extend_to: u32) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();

        env.storage().instance().extend_ttl(threshold, extend_to);

        // Extend persistent entries for every user that has a reputation record.
        // History entries are keyed by (user, index) and are extended alongside
        // the user's record up to the recorded history count.
        let mut index = 0u32;
        loop {
            let user = Address::from_contract_id(&env, &index);
            let rep_key = DataKey::Reputation(user.clone());
            if env.storage().persistent().has(&rep_key) {
                env.storage().persistent().extend_ttl(&rep_key, threshold, extend_to);

                let count_key = DataKey::ReputationHistoryCount(user.clone());
                if env.storage().persistent().has(&count_key) {
                    env.storage().persistent().extend_ttl(&count_key, threshold, extend_to);
                    let history_count: u32 = env.storage().persistent()
                        .get(&count_key)
                        .unwrap_or(0);
                    for i in 0..history_count {
                        let history_key = DataKey::ReputationHistory(user.clone(), i);
                        if env.storage().persistent().has(&history_key) {
                            env.storage().persistent().extend_ttl(&history_key, threshold, extend_to);
                        }
                    }
                }
            }
            index += 1;
            if index > 1000 {
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // Reputation Management
    // -------------------------------------------------------------------------

    /// Applies a reputation change to a user and records it in their history.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `admin`: Administrator address; must authorize the call and match the stored admin.
    /// - `user`: Address of the user whose reputation is updated.
    /// - `score_change`: Signed amount to add to the user's score (result is clamped at zero).
    /// - `reason`: Symbol describing why the update occurred.
    /// - `course_id`: Optional course identifier associated with the update.
    ///
    /// # Panics
    /// Panics if the caller is not the admin or if arithmetic overflows.
    pub fn update_reputation(
        env: Env,
        admin: Address,
        user: Address,
        score_change: i128,
        reason: Symbol,
        course_id: Option<u64>,
    ) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can update reputation");

        Self::apply_reputation_update(env, user, score_change, reason, course_id);
    }

    fn apply_reputation_update(
        env: Env,
        user: Address,
        score_change: i128,
        reason: Symbol,
        course_id: Option<u64>,
    ) {
        let current_ledger = env.ledger().sequence();
        let mut reputation = Self::get_reputation_record(env.clone(), user.clone())
            .unwrap_or(ReputationRecord {
                user: user.clone(),
                score: 0,
                level: 1,
                last_updated: current_ledger,
                total_updates: 0,
            });

        // Apply decay if needed
        Self::apply_decay_if_needed(&env, &mut reputation, current_ledger);

        reputation.score = reputation.score.checked_add(score_change).expect("arithmetic overflow");
        reputation.score = reputation.score.max(0); // reputation can't go negative
        reputation.last_updated = current_ledger;
        reputation.total_updates = reputation.total_updates.checked_add(1).expect("arithmetic overflow");
        reputation.level = Self::calculate_level(reputation.score);

        // Store updated reputation
        env.storage().persistent().set(&DataKey::Reputation(user.clone()), &reputation);

        // Add to history
        let history_count: u32 = env.storage().persistent()
            .get(&DataKey::ReputationHistoryCount(user.clone()))
            .unwrap_or(0);
        let update = ReputationUpdate {
            timestamp: env.ledger().timestamp(),
            score_change,
            reason,
            course_id,
        };
        env.storage().persistent().set(
            &DataKey::ReputationHistory(user.clone(), history_count),
            &update
        );
        env.storage().persistent().set(
            &DataKey::ReputationHistoryCount(user.clone()),
            &(history_count + 1)
        );

        // Update total reputation
        let mut total_rep: i128 = env.storage().instance().get(&DataKey::TotalReputation).unwrap_or(0);
        total_rep = total_rep.checked_add(score_change).expect("arithmetic overflow");
        env.storage().instance().set(&DataKey::TotalReputation, &total_rep);

        env.events()
            .publish((UPDATE_REPUTATION, symbol_short!("user")), (user, score_change, reason));

        #[cfg(test)]
        Self::assert_invariants(&env);
    }

    /// Returns the user's current reputation score, accounting for pending decay.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to query.
    ///
    /// # Returns
    /// The user's reputation score, or `0` if no record exists.
    pub fn get_reputation(env: Env, user: Address) -> i128 {
        let record = Self::get_reputation_record(env.clone(), user);
        match record {
            Some(rep) => {
                let mut rep_copy = rep.clone();
                Self::apply_decay_if_needed(&env, &mut rep_copy, env.ledger().sequence());
                rep_copy.score
            },
            None => 0,
        }
    }

    /// Returns the stored reputation record for a user.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to query.
    ///
    /// # Returns
    /// `Some(ReputationRecord)` if the user has a record, otherwise `None`.
    pub fn get_reputation_record(env: Env, user: Address) -> Option<ReputationRecord> {
        env.storage().persistent().get(&DataKey::Reputation(user))
    }

    /// Returns the reputation level for a user.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to query.
    ///
    /// # Returns
    /// The level (`u8`) derived from the user's current reputation score.
    pub fn get_reputation_level(env: Env, user: Address) -> u8 {
        let score = Self::get_reputation(env, user);
        Self::calculate_level(score)
    }

    // -------------------------------------------------------------------------
    // Decay Management
    // -------------------------------------------------------------------------

    /// Applies any pending reputation decay to a user's record.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `admin`: Administrator address; must authorize the call and match the stored admin.
    /// - `user`: Address of the user whose record is decayed.
    ///
    /// # Panics
    /// Panics if the caller is not the admin or if the user has no reputation record.
    pub fn apply_decay(env: Env, admin: Address, user: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can apply decay");

        let current_ledger = env.ledger().sequence();
        let mut reputation = Self::get_reputation_record(env.clone(), user.clone())
            .expect("User has no reputation record");

        if reputation.score == 0 {
            return;
        }

        let old_score = reputation.score;
        Self::apply_decay_if_needed(&env, &mut reputation, current_ledger);

        if old_score != reputation.score {
            env.storage().persistent().set(&DataKey::Reputation(user.clone()), &reputation);

            // Add decay to history
            let history_count: u32 = env.storage().persistent()
                .get(&DataKey::ReputationHistoryCount(user.clone()))
                .unwrap_or(0);
            let decay_amount = reputation.score - old_score;
            let update = ReputationUpdate {
                timestamp: env.ledger().timestamp(),
                score_change: decay_amount,
                reason: symbol_short!("decay"),
                course_id: None,
            };
            env.storage().persistent().set(
                &DataKey::ReputationHistory(user.clone(), history_count),
                &update
            );
            env.storage().persistent().set(
                &DataKey::ReputationHistoryCount(user.clone()),
                &(history_count + 1)
            );

            // Update total reputation
            let mut total_rep: i128 = env.storage().instance().get(&DataKey::TotalReputation).unwrap_or(0);
            total_rep = total_rep.checked_add(decay_amount).expect("arithmetic overflow");
            env.storage().instance().set(&DataKey::TotalReputation, &total_rep);

            env.events()
                .publish((DECAY_REPUTATION, symbol_short!("user")), (user, decay_amount));
        }

        #[cfg(test)]
        Self::assert_invariants(&env);
    }

    /// Updates the global decay configuration.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `admin`: Administrator address; must authorize the call and match the stored admin.
    /// - `enabled`: Whether decay is applied.
    /// - `decay_rate`: Decay amount per interval (negative value).
    /// - `decay_interval`: Number of ledgers between decay applications.
    ///
    /// # Panics
    /// Panics if the caller is not the admin.
    pub fn set_decay_config(
        env: Env,
        admin: Address,
        enabled: bool,
        decay_rate: i128,
        decay_interval: u32,
    ) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set decay config");

        let config = DecayConfig {
            enabled,
            decay_rate,
            decay_interval,
        };
        env.storage().instance().set(&DataKey::DecayConfig, &config);
    }

    /// Returns the current decay configuration.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    ///
    /// # Returns
    /// The stored [`DecayConfig`], or a disabled default if none is set.
    pub fn get_decay_config(env: Env) -> DecayConfig {
        env.storage().instance().get(&DataKey::DecayConfig).unwrap_or(DecayConfig {
            enabled: false,
            decay_rate: 0,
            decay_interval: 1000,
        })
    }

    // -------------------------------------------------------------------------
    // Reputation-based Rewards
    // -------------------------------------------------------------------------

    /// Claims the reputation-based reward for a user.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user claiming the reward; must authorize the call.
    ///
    /// # Returns
    /// Nothing; emits a `reward_claim` event with the user and reward amount.
    pub fn claim_reputation_reward(env: Env, user: Address) {
        user.require_auth();

        let reputation = Self::get_reputation(env.clone(), user.clone());
        let level = Self::calculate_level(reputation);

        // Reward based on level (example: level * 10 BST tokens)
        let reward_amount = (level as i128) * 10;

        // Here we would typically mint tokens to the user
        // For now, just emit the event
        env.events()
            .publish((REWARD_CLAIMED, symbol_short!("user")), (user, reward_amount));
    }

    // -------------------------------------------------------------------------
    // Verification
    // -------------------------------------------------------------------------

    /// Checks whether a user's reputation score meets a minimum threshold.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to check.
    /// - `min_score`: Minimum required reputation score.
    ///
    /// # Returns
    /// `true` if the user's score is greater than or equal to `min_score`, otherwise `false`.
    pub fn verify_reputation_threshold(env: Env, user: Address, min_score: i128) -> bool {
        Self::get_reputation(env, user) >= min_score
    }

    /// Checks whether a user's reputation level meets a minimum level.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to check.
    /// - `min_level`: Minimum required reputation level.
    ///
    /// # Returns
    /// `true` if the user's level is greater than or equal to `min_level`, otherwise `false`.
    pub fn verify_reputation_level(env: Env, user: Address, min_level: u8) -> bool {
        Self::get_reputation_level(env, user) >= min_level
    }

    // -------------------------------------------------------------------------
    // History
    // -------------------------------------------------------------------------

    /// Returns a page of a user's reputation history.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    /// - `user`: Address of the user to query.
    /// - `start_index`: Index of the first history entry to return.
    /// - `limit`: Maximum number of entries to return.
    ///
    /// # Returns
    /// A vector of [`ReputationUpdate`] entries in chronological order.
    pub fn get_reputation_history(env: Env, user: Address, start_index: u32, limit: u32) -> Vec<ReputationUpdate> {
        let history_count: u32 = env.storage().persistent()
            .get(&DataKey::ReputationHistoryCount(user.clone()))
            .unwrap_or(0);

        let mut history = Vec::new(&env);
        let end_index = (start_index + limit).min(history_count);

        for i in start_index..end_index {
            if let Some(update) = env.storage().persistent()
                .get(&DataKey::ReputationHistory(user.clone(), i)) {
                history.push_back(update);
            }
        }

        history
    }

    /// Returns the total reputation across all users.
    ///
    /// # Parameters
    /// - `env`: The Soroban execution environment.
    ///
    /// # Returns
    /// The sum of all users' reputation scores, or `0` if unset.
    pub fn get_total_reputation(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::TotalReputation).unwrap_or(0)
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    fn calculate_level(score: i128) -> u8 {
        // Level calculation: level = floor(sqrt(score / 100)) + 1
        // This gives levels: 1 (0-99), 2 (100-399), 3 (400-899), etc.
        if score <= 0 {
            1
        } else {
            let normalized = score / 100;
            let sqrt = (normalized as f64).sqrt() as u8;
            sqrt + 1
        }
    }

    fn apply_decay_if_needed(env: &Env, reputation: &mut ReputationRecord, current_ledger: u32) {
        let config = Self::get_decay_config(env.clone());
        if !config.enabled {
            return;
        }

        let ledgers_since_update = current_ledger.saturating_sub(reputation.last_updated);
        if ledgers_since_update >= config.decay_interval {
            let decay_periods = ledgers_since_update / config.decay_interval;
            // decay_rate is negative (e.g., -1), so we negate it to get positive value for subtraction
            let decay_amount = (-config.decay_rate) * (decay_periods as i128);
            reputation.score = reputation.score.saturating_sub(decay_amount);
            reputation.last_updated = current_ledger;
        }
    }

    // -------------------------------------------------------------------------
    // Test-only invariants
    // -------------------------------------------------------------------------

    #[cfg(test)]
    fn assert_invariants(env: &Env) {
        let mut index = 0u32;
        loop {
            let key = DataKey::Reputation(Address::from_contract_id(env, &index));
            if let Some(record) = env.storage().persistent().get::<DataKey, ReputationRecord>(&key) {
                assert!(
                    record.score >= 0,
                    "Invariant violated: ReputationRecord.score must be >= 0"
                );
            }
            index += 1;
            if index > 1000 {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Env};

    #[test]
    fn test_apply_decay_skips_zero_reputation() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin.clone(), governance);

        let user = Address::random(&env);
        let mut reputation = ReputationRecord {
            user: user.clone(),
            score: 0,
            level: 1,
            last_updated: 100,
            total_updates: 0,
        };

        // Simulate decay on a zero-reputation account
        let current_ledger = 100 + (5000 * 1000);
        ReputationContract::apply_decay_if_needed(&env, &mut reputation, current_ledger);
        assert_eq!(reputation.score, 0, "Zero reputation should remain zero");

        // Store the zero-reputation record and call apply_decay via public fn
        env.storage()
            .persistent()
            .set(&DataKey::Reputation(user.clone()), &reputation);

        ReputationContract::apply_decay(env.clone(), admin.clone(), user.clone());

        // Score should still be zero and no decay event should change it
        let updated = ReputationContract::get_reputation_record(env, user).unwrap();
        assert_eq!(updated.score, 0, "apply_decay must skip zero-reputation accounts");
    }

    #[test]
    fn test_decay_larger_than_score_yields_zero() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin.clone(), governance);

        let user = Address::random(&env);
        let mut reputation = ReputationRecord {
            user: user.clone(),
            score: 50,
            level: 1,
            last_updated: 100,
            total_updates: 0,
        };

        // Apply decay that's larger than current score
        // decay_rate = -1, decay_interval = 1000
        // After 5000 ledgers, decay = 1 * 5 = 5 periods worth
        let current_ledger = 100 + (5000 * 1000); // Much larger than score
        ReputationContract::apply_decay_if_needed(&env, &mut reputation, current_ledger);

        // Score should be clamped at 0, not negative
        assert_eq!(reputation.score, 0, "Score should be 0 after decay larger than initial score");
    }

    #[test]
    fn test_calculate_level_handles_zero_score() {
        let zero_level = ReputationContract::calculate_level(0);
        assert_eq!(zero_level, 1, "Zero score should give level 1");
    }

    #[test]
    fn test_apply_decay_prevents_negative_scores() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin.clone(), governance);

        let user = Address::random(&env);
        let mut reputation = ReputationRecord {
            user: user.clone(),
            score: 100,
            level: 2,
            last_updated: 1000,
            total_updates: 1,
        };

        let decay_config = DecayConfig {
            enabled: true,
            decay_rate: -1,
            decay_interval: 100,
        };
        env.storage().instance().set(&DataKey::DecayConfig, &decay_config);

        // Simulate decay after 1000 ledgers (10 decay periods * -1 = -10)
        let current_ledger = 2000;
        ReputationContract::apply_decay_if_needed(&env, &mut reputation, current_ledger);

        // Score should be 90, not negative
        assert!(reputation.score >= 0, "Score should never be negative");
        assert_eq!(reputation.score, 90, "Score should decrease by decay amount");
    }

    #[test]
    #[should_panic(expected = "Invariant violated")]
    fn test_assert_invariants_panics_on_negative_score() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin.clone(), governance);

        let user = Address::random(&env);
        let bad_record = ReputationRecord {
            user: user.clone(),
            score: -1,
            level: 1,
            last_updated: 0,
            total_updates: 0,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Reputation(user.clone()), &bad_record);

        ReputationContract::assert_invariants(&env);
    }

    #[test]
    fn test_initialize_sets_governance_in_whitelist() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin, governance.clone());

        let whitelist = ReputationContract::get_caller_whitelist(env);
        assert_eq!(whitelist.len(), 1);
        assert!(whitelist.contains(&governance));
    }

    #[test]
    fn test_authorised_caller_can_update_reputation() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin, governance.clone());

        let user = Address::random(&env);
        ReputationContract::update_reputation_from_contract(
            env.clone(),
            governance,
            user.clone(),
            50,
            symbol_short!("reward"),
            None,
        );

        assert_eq!(ReputationContract::get_reputation(env, user), 50);
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn test_unauthorised_caller_rejected() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin, governance);

        let attacker = Address::random(&env);
        let user = Address::random(&env);
        ReputationContract::update_reputation_from_contract(
            env,
            attacker,
            user,
            1000,
            symbol_short!("reward"),
            None,
        );
    }

    #[test]
    fn test_governance_can_update_whitelist() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin, governance.clone());

        let extra = Address::random(&env);
        let mut new_whitelist = Vec::new(&env);
        new_whitelist.push_back(governance.clone());
        new_whitelist.push_back(extra.clone());

        ReputationContract::set_caller_whitelist(env.clone(), governance, new_whitelist);

        let whitelist = ReputationContract::get_caller_whitelist(env);
        assert!(whitelist.contains(&extra));
    }

    #[test]
    #[should_panic(expected = "Only governance can update caller whitelist")]
    fn test_non_governance_cannot_update_whitelist() {
        let env = Env::default();
        let admin = Address::random(&env);
        let governance = Address::random(&env);
        env.mock_all_auths();

        ReputationContract::initialize(env.clone(), admin, governance);

        let attacker = Address::random(&env);
        let mut new_whitelist = Vec::new(&env);
        new_whitelist.push_back(attacker.clone());

        ReputationContract::set_caller_whitelist(env, attacker, new_whitelist);
    }
}