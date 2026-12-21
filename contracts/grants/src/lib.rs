#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, vec, Address, Env, IntoVal, String,
    Symbol, Vec,
};

const TTL_THRESHOLD: u32 = 100;
const TTL_EXTEND_TO: u32 = 500;

// =============================================================================
// Storage keys
// =============================================================================

#[contracttype]
pub enum DataKey {
    Admin,
    TokenContract,
    Grant(u64),                          // id → GrantRecord
    GrantMilestone(u64, u32),            // (grant_id, milestone_idx) → MilestoneRecord
    GrantReporting(u64),                 // id → Vec<ReportRecord>
    NextGrantId,                         // u64 counter
    ApplicantGrants(Address),            // address → Vec<u64>
    CallerWhitelist,                     // Vec<Address> of authorised cross-contract callers
    Governance,                          // Address of the governance contract
    PendingWhitelistUpdate,              // Vec<Address> proposed by governance
}

// =============================================================================
// Types
// =============================================================================

#[contracttype]
#[derive(Clone)]
pub struct GrantRecord {
    pub id: u64,
    pub applicant: Address,
    pub title: String,
    pub description: String,
    pub total_amount: i128,
    pub status: Symbol,                  // "pending", "approved", "active", "completed", "rejected"
    pub created_at: u64,
    pub approved_at: u64,
    pub milestone_count: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct MilestoneRecord {
    pub grant_id: u64,
    pub milestone_idx: u32,
    pub description: String,
    pub amount: i128,
    pub released: bool,
    pub released_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct ReportRecord {
    pub grant_id: u64,
    pub milestone_idx: u32,
    pub report_idx: u32,
    pub content: String,
    pub submitted_at: u64,
}

// =============================================================================
// Contract
// =============================================================================

#[contract]
pub struct GrantsContract;

#[contractimpl]
impl GrantsContract {
    // -------------------------------------------------------------------------
    // Admin
    // -------------------------------------------------------------------------

    pub fn initialize(env: Env, admin: Address, token_contract: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::TokenContract, &token_contract);
        env.storage().instance().set(&DataKey::NextGrantId, &1_u64);

        let grant_contract = env.current_contract_address();
        let max_allowance: i128 = i128::MAX;
        let _: () = env.invoke_contract(
            &token_contract,
            &symbol_short!("approve"),
            soroban_sdk::vec![
                &env,
                admin.into_val(&env),
                grant_contract.into_val(&env),
                max_allowance.into_val(&env),
            ],
        );
    }

    pub fn get_admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    // -------------------------------------------------------------------------
    // Cross-contract caller whitelist
    // -------------------------------------------------------------------------

    pub fn get_caller_whitelist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| vec![&env])
    }

    /// Propose a new caller whitelist. Only the governance contract may call this.
    pub fn propose_whitelist_update(env: Env, governance: Address, new_whitelist: Vec<Address>) {
        governance.require_auth();
        let stored_governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .expect("Governance not set");
        assert!(
            governance == stored_governance,
            "Only governance can update whitelist"
        );
        env.storage()
            .instance()
            .set(&DataKey::PendingWhitelistUpdate, &new_whitelist);
        env.events().publish(
            (symbol_short!("grants"), symbol_short!("wlprop")),
            new_whitelist.len(),
        );
    }

    /// Apply a previously proposed whitelist update. Only governance may call this.
    pub fn apply_whitelist_update(env: Env, governance: Address) {
        governance.require_auth();
        let stored_governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .expect("Governance not set");
        assert!(
            governance == stored_governance,
            "Only governance can update whitelist"
        );
        let pending: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::PendingWhitelistUpdate)
            .expect("No pending whitelist update");
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &pending);
        env.storage()
            .instance()
            .remove(&DataKey::PendingWhitelistUpdate);
        env.events().publish(
            (symbol_short!("grants"), symbol_short!("wlupd")),
            pending.len(),
        );
    }

    fn require_whitelisted_caller(env: &Env, caller: &Address) {
        let allowed_callers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| vec![env]);
        assert!(
            allowed_callers.contains(caller),
            "Caller not authorised"
        );
    }

    // -------------------------------------------------------------------------
    // Grant Application
    // -------------------------------------------------------------------------

    pub fn apply_for_grant(
        env: Env,
        applicant: Address,
        title: String,
        description: String,
        total_amount: i128,
        milestone_count: u32,
    ) -> u64 {
        applicant.require_auth();
        assert!(total_amount > 0, "Amount must be positive");
        assert!(milestone_count > 0, "Must have at least one milestone");

        let id: u64 = env.storage().instance().get(&DataKey::NextGrantId).unwrap();
        let grant = GrantRecord {
            id,
            applicant: applicant.clone(),
            title,
            description,
            total_amount,
            status: symbol_short!("pending"),
            created_at: env.ledger().timestamp(),
            approved_at: 0,
            milestone_count,
        };

        env.storage().persistent().set(&DataKey::Grant(id), &grant);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Grant(id), TTL_THRESHOLD, TTL_EXTEND_TO);

        // Add to applicant's grant list
        let index_key = DataKey::ApplicantGrants(applicant.clone());
        let mut grants: Vec<u64> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| vec![&env]);
        grants.push_back(id);
        env.storage().persistent().set(&index_key, &grants);
        env.storage()
            .persistent()
            .extend_ttl(&index_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        env.storage()
            .instance()
            .set(&DataKey::NextGrantId, &(id + 1));

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("applied")),
            (id, applicant, total_amount),
        );

        id
    }

    // -------------------------------------------------------------------------
    // Grant Approval Workflow
    // -------------------------------------------------------------------------

    pub fn approve_grant(env: Env, admin: Address, grant_id: u64) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can approve grants");

        let mut grant: GrantRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grant_id))
            .expect("Grant not found");

        assert!(grant.status == symbol_short!("pending"), "Grant not pending");

        grant.status = symbol_short!("approved");
        grant.approved_at = env.ledger().timestamp();
        env.storage()
            .persistent()
            .set(&DataKey::Grant(grant_id), &grant);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Grant(grant_id), TTL_THRESHOLD, TTL_EXTEND_TO);

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("approved")),
            (grant_id, grant.applicant),
        );
    }

    pub fn reject_grant(env: Env, admin: Address, grant_id: u64) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can reject grants");

        let mut grant: GrantRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grant_id))
            .expect("Grant not found");

        assert!(grant.status == symbol_short!("pending"), "Grant not pending");

        grant.status = symbol_short!("rejected");
        env.storage()
            .persistent()
            .set(&DataKey::Grant(grant_id), &grant);

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("rejected")),
            (grant_id, grant.applicant),
        );
    }

    // -------------------------------------------------------------------------
    // Milestone-Based Fund Release
    // -------------------------------------------------------------------------

    pub fn set_milestone(
        env: Env,
        admin: Address,
        grant_id: u64,
        milestone_idx: u32,
        description: String,
        amount: i128,
    ) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set milestones");

        let grant: GrantRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grant_id))
            .expect("Grant not found");

        assert!(milestone_idx < grant.milestone_count, "Invalid milestone index");
        assert!(amount > 0, "Amount must be positive");

        let milestone = MilestoneRecord {
            grant_id,
            milestone_idx,
            description,
            amount,
            released: false,
            released_at: 0,
        };

        let key = DataKey::GrantMilestone(grant_id, milestone_idx);
        env.storage().persistent().set(&key, &milestone);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("milestone")),
            (grant_id, milestone_idx, amount),
        );
    }

    pub fn release_milestone_funds(env: Env, admin: Address, grant_id: u64, milestone_idx: u32) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can release funds");
        Self::require_whitelisted_caller(&env, &admin);

        let mut grant: GrantRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grant_id))
            .expect("Grant not found");

        assert!(grant.status == symbol_short!("approved"), "Grant not approved");

        let key = DataKey::GrantMilestone(grant_id, milestone_idx);
        let mut milestone: MilestoneRecord = env
            .storage()
            .persistent()
            .get(&key)
            .expect("Milestone not found");

        assert!(!milestone.released, "Milestone already released");

        milestone.released = true;
        milestone.released_at = env.ledger().timestamp();
        env.storage().persistent().set(&key, &milestone);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        if grant.status == symbol_short!("approved") {
            grant.status = symbol_short!("active");
        }

        let mut all_released = true;
        for idx in 0..grant.milestone_count {
            let milestone: MilestoneRecord = env
                .storage()
                .persistent()
                .get(&DataKey::GrantMilestone(grant_id, idx))
                .expect("Milestone not found");
            if !milestone.released {
                all_released = false;
                break;
            }
        }
        if all_released {
            grant.status = symbol_short!("completed");
        }

        env.storage().persistent().set(&DataKey::Grant(grant_id), &grant);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Grant(grant_id), TTL_THRESHOLD, TTL_EXTEND_TO);

        // Transfer tokens to applicant via approved allowance
        let token_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenContract)
            .unwrap();
        let grant_contract = env.current_contract_address();
        let _: () = env.invoke_contract(
            &token_contract,
            &Symbol::new(&env, "transfer_from"),
            soroban_sdk::vec![
                &env,
                grant_contract.into_val(&env),
                admin.into_val(&env),
                grant.applicant.clone().into_val(&env),
                milestone.amount.into_val(&env),
            ],
        );

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("released")),
            (grant_id, milestone_idx, milestone.amount),
        );
    }

    // -------------------------------------------------------------------------
    // Grant Reporting
    // -------------------------------------------------------------------------

    pub fn submit_report(
        env: Env,
        applicant: Address,
        grant_id: u64,
        milestone_idx: u32,
        content: String,
    ) {
        applicant.require_auth();
        Self::require_whitelisted_caller(&env, &applicant);

        let mut grant: GrantRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grant_id))
            .expect("Grant not found");

        assert!(grant.applicant == applicant, "Only grant applicant can report");
        assert!(
            grant.status == symbol_short!("approved") || grant.status == symbol_short!("active"),
            "Grant not approved"
        );

        let milestone_key = DataKey::GrantMilestone(grant_id, milestone_idx);
        let mut milestone: MilestoneRecord = env
            .storage()
            .persistent()
            .get(&milestone_key)
            .expect("Milestone not found");

        assert!(!milestone.released, "Milestone already released");

        let report_key = DataKey::GrantReporting(grant_id);
        let mut reports: Vec<ReportRecord> = env
            .storage()
            .persistent()
            .get(&report_key)
            .unwrap_or_else(|| vec![&env]);

        let report = ReportRecord {
            grant_id,
            milestone_idx,
            report_idx: reports.len() as u32,
            content,
            submitted_at: env.ledger().timestamp(),
        };

        reports.push_back(report);
        env.storage().persistent().set(&report_key, &reports);
        env.storage()
            .persistent()
            .extend_ttl(&report_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        milestone.released = true;
        milestone.released_at = env.ledger().timestamp();
        env.storage().persistent().set(&milestone_key, &milestone);
        env.storage()
            .persistent()
            .extend_ttl(&milestone_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        if grant.status == symbol_short!("approved") {
            grant.status = symbol_short!("active");
        }

        let mut all_released = true;
        for idx in 0..grant.milestone_count {
            let milestone: MilestoneRecord = env
                .storage()
                .persistent()
                .get(&DataKey::GrantMilestone(grant_id, idx))
                .expect("Milestone not found");
            if !milestone.released {
                all_released = false;
                break;
            }
        }
        if all_released {
            grant.status = symbol_short!("completed");
        }

        env.storage().persistent().set(&DataKey::Grant(grant_id), &grant);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Grant(grant_id), TTL_THRESHOLD, TTL_EXTEND_TO);

        let token_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenContract)
            .unwrap();
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        let grant_contract = env.current_contract_address();
        let _: () = env.invoke_contract(
            &token_contract,
            &Symbol::new(&env, "transfer_from"),
            soroban_sdk::vec![
                &env,
                grant_contract.into_val(&env),
                admin.into_val(&env),
                grant.applicant.clone().into_val(&env),
                milestone.amount.into_val(&env),
            ],
        );

        env.events().publish(
            (symbol_short!("grants"), symbol_short!("report")),
            (grant_id, milestone_idx, reports.len() as u32),
        );
        env.events().publish(
            (symbol_short!("grants"), symbol_short!("released")),
            (grant_id, milestone_idx, milestone.amount),
        );
    }

    // -------------------------------------------------------------------------
    // Reading
    // -------------------------------------------------------------------------

    pub fn get_grant(env: Env, grant_id: u64) -> Option<GrantRecord> {
        let key = DataKey::Grant(grant_id);
        let grant = env.storage().persistent().get(&key)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Some(grant)
    }

    pub fn get_milestone(
        env: Env,
        grant_id: u64,
        milestone_idx: u32,
    ) -> Option<MilestoneRecord> {
        let key = DataKey::GrantMilestone(grant_id, milestone_idx);
        let milestone = env.storage().persistent().get(&key)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Some(milestone)
    }

    pub fn get_grant_reports(env: Env, grant_id: u64) -> Vec<ReportRecord> {
        let key = DataKey::GrantReporting(grant_id);
        match env.storage().persistent().get(&key) {
            Some(reports) => {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
                reports
            }
            None => vec![&env],
        }
    }

    pub fn get_applicant_grants(env: Env, applicant: Address) -> Vec<u64> {
        let key = DataKey::ApplicantGrants(applicant);
        match env.storage().persistent().get(&key) {
            Some(grants) => {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
                grants
            }
            None => vec![&env],
        }
    }
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{contract, contractimpl, contracttype};
    use soroban_sdk::testutils::Address as _;

    #[contracttype]
    enum MockTokenDataKey {
        Allowance(Address, Address),
        LatestTransfer(Address),
    }

    #[contract]
    struct MockTokenContract;

    #[contractimpl]
    impl MockTokenContract {
        pub fn approve(env: Env, owner: Address, spender: Address, amount: i128) {
            assert!(amount >= 0, "Amount must be non-negative");
            owner.require_auth();
            env.storage()
                .instance()
                .set(&MockTokenDataKey::Allowance(owner, spender), &amount);
        }

        pub fn transfer_from(
            env: Env,
            spender: Address,
            from: Address,
            to: Address,
            amount: i128,
        ) {
            assert!(amount > 0, "Amount must be positive");
            spender.require_auth();

            let key = MockTokenDataKey::Allowance(from.clone(), spender.clone());
            let allowance: i128 = env.storage().instance().get(&key).unwrap_or(0);
            assert!(allowance >= amount, "Allowance exceeded");
            env.storage()
                .instance()
                .set(&key, &(allowance - amount));

            let transfer_key = MockTokenDataKey::LatestTransfer(from.clone());
            env.storage().instance().set(&transfer_key, &amount);
            env.events().publish(
                (symbol_short!("token"), Symbol::new(&env, "transfer_from")),
                (spender, from, to, amount),
            );
        }
    }

    fn setup() -> (Env, GrantsContractClient<'static>, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, GrantsContract);
        let token_id = env.register_contract(None, MockTokenContract);
        let client = GrantsContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.initialize(&admin, &token_id);
        (env, client, admin, token_id)
    }

    fn setup_with_whitelist() -> (Env, GrantsContractClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, GrantsContract);
        let token_id = env.register_contract(None, MockTokenContract);
        let client = GrantsContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let governance = Address::generate(&env);
        client.initialize(&admin, &token_id);
        env.as_contract(&contract_id, || {
            env.storage()
                .instance()
                .set(&DataKey::Governance, &governance);
            env.storage().instance().set(
                &DataKey::CallerWhitelist,
                &vec![&env, admin.clone()],
            );
        });
        (env, client, admin, token_id, governance)
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn test_release_milestone_funds_rejects_unauthorized_caller() {
        let (env, client, admin, _token_id, _governance) = setup_with_whitelist();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let grant_id = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        client.approve_grant(&admin, &grant_id);
        let milestone_desc = String::from_str(&env, "Phase 1");
        client.set_milestone(&admin, &grant_id, &0, &milestone_desc, &1000);

        // An attacker-controlled address not on the whitelist attempts to release funds.
        let attacker = Address::generate(&env);
        client.release_milestone_funds(&attacker, &grant_id, &0);
    }

    #[test]
    #[should_panic(expected = "Caller not authorised")]
    fn test_submit_report_rejects_unauthorized_caller() {
        let (env, client, admin, _token_id, _governance) = setup_with_whitelist();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let grant_id = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        client.approve_grant(&admin, &grant_id);
        let milestone_desc = String::from_str(&env, "Phase 1");
        client.set_milestone(&admin, &grant_id, &0, &milestone_desc, &1000);

        let report = String::from_str(&env, "Milestone completed");
        client.submit_report(&applicant, &grant_id, &0, &report);
    }

    #[test]
    fn test_whitelist_update_requires_governance() {
        let (env, client, _admin, _token_id, governance) = setup_with_whitelist();
        let new_caller = Address::generate(&env);
        let new_whitelist = vec![&env, new_caller.clone()];

        client.propose_whitelist_update(&governance, &new_whitelist);
        client.apply_whitelist_update(&governance);

        let whitelist = client.get_caller_whitelist();
        assert_eq!(whitelist.len(), 1);
        assert_eq!(whitelist.get(0).unwrap(), new_caller);
    }

    #[test]
    #[should_panic(expected = "Only governance can update whitelist")]
    fn test_whitelist_update_rejects_non_governance() {
        let (env, client, _admin, _token_id, _governance) = setup_with_whitelist();
        let attacker = Address::generate(&env);
        let new_whitelist = vec![&env, attacker.clone()];
        client.propose_whitelist_update(&attacker, &new_whitelist);
    }

    #[test]
    fn test_initialize() {
        let (_, client, admin, _) = setup();
        assert_eq!(client.get_admin(), admin);
    }

    #[test]
    fn test_apply_for_grant() {
        let (env, client, _, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Blockchain Education");
        let desc = String::from_str(&env, "Course development");

        let id = client.apply_for_grant(&applicant, &title, &desc, &1000, &2);
        assert_eq!(id, 1);

        let grant = client.get_grant(&id).unwrap();
        assert_eq!(grant.applicant, applicant);
        assert_eq!(grant.total_amount, 1000);
        assert_eq!(grant.milestone_count, 2);
    }

    #[test]
    fn test_approve_grant() {
        let (env, client, admin, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let id = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        client.approve_grant(&admin, &id);

        let grant = client.get_grant(&id).unwrap();
        assert_eq!(grant.status, symbol_short!("approved"));
    }

    #[test]
    fn test_reject_grant() {
        let (env, client, admin, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let id = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        client.reject_grant(&admin, &id);

        let grant = client.get_grant(&id).unwrap();
        assert_eq!(grant.status, symbol_short!("rejected"));
    }

    #[test]
    fn test_set_milestone() {
        let (env, client, admin, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let grant_id = client.apply_for_grant(&applicant, &title, &desc, &1000, &2);
        client.approve_grant(&admin, &grant_id);

        let milestone_desc = String::from_str(&env, "Phase 1");
        client.set_milestone(&admin, &grant_id, &0, &milestone_desc, &500);

        let milestone = client.get_milestone(&grant_id, &0).unwrap();
        assert_eq!(milestone.amount, 500);
        assert!(!milestone.released);
    }

    #[test]
    fn test_submit_report_auto_releases_milestone() {
        let (env, client, admin, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let grant_id = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        client.approve_grant(&admin, &grant_id);

        let milestone_desc = String::from_str(&env, "First milestone");
        client.set_milestone(&admin, &grant_id, &0, &milestone_desc, &1000);

        let report = String::from_str(&env, "Milestone completed");
        client.submit_report(&applicant, &grant_id, &0, &report);

        let reports = client.get_grant_reports(&grant_id);
        assert_eq!(reports.len(), 1);

        let milestone = client.get_milestone(&grant_id, &0).unwrap();
        assert!(milestone.released);

        let grant = client.get_grant(&grant_id).unwrap();
        assert_eq!(grant.status, symbol_short!("completed"));
    }

    #[test]
    fn test_get_applicant_grants() {
        let (env, client, _admin, _) = setup();
        let applicant = Address::generate(&env);
        let title = String::from_str(&env, "Test");
        let desc = String::from_str(&env, "Test");

        let id1 = client.apply_for_grant(&applicant, &title, &desc, &1000, &1);
        let id2 = client.apply_for_grant(&applicant, &title, &desc, &2000, &1);

        let grants = client.get_applicant_grants(&applicant);
        assert_eq!(grants.len(), 2);
        assert_eq!(grants.get(0).unwrap(), id1);
        assert_eq!(grants.get(1).unwrap(), id2);
    }
}
