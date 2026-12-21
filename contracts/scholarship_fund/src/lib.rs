#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, Address, Env, Symbol, Vec,
};

#[contracttype]
pub enum DataKey {
    Admin,
    FundBalance,
    Token,
    Application(u64),
    ApplicationCount,
    DonorTotal(Address),
    CallerWhitelist,
    Governance,
}

#[contracttype]
#[derive(Clone)]
pub struct ScholarshipApplication {
    pub id: u64,
    pub student: Address,
    pub amount_requested: i128,
    pub status: u8,
    pub applied_at: u64,
}

const DONATE: Symbol = symbol_short!("donate");
const APPLY: Symbol = symbol_short!("apply");
const APPROVE: Symbol = symbol_short!("appr");
const DISTRIBUTE: Symbol = symbol_short!("dist");
const DISBURSE: Symbol = symbol_short!("disb");

#[contract]
pub struct ScholarshipFundContract;

#[contractimpl]
impl ScholarshipFundContract {
    pub fn initialize(env: Env, admin: Address) {
        assert!(
            !env.storage().instance().has(&DataKey::Admin),
            "Already initialized"
        );
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::FundBalance, &0_i128);
        env.storage().instance().set(&DataKey::ApplicationCount, &0_u64);
        let empty: Vec<Address> = Vec::new(&env);
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &empty);
    }

    /// Sets the governance contract address. Only the admin may call this.
    /// Once set, whitelist updates must be routed through governance.
    pub fn set_governance(env: Env, admin: Address, governance: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set governance");
        env.storage()
            .instance()
            .set(&DataKey::Governance, &governance);
    }

    /// Updates the caller whitelist. Requires a governance proposal: the
    /// caller must be the configured governance contract, which must itself
    /// authorise the call.
    pub fn update_caller_whitelist(env: Env, caller: Address, allowed: Vec<Address>) {
        caller.require_auth();
        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .expect("Governance not configured");
        assert!(caller == governance, "Only governance can update whitelist");
        env.storage()
            .instance()
            .set(&DataKey::CallerWhitelist, &allowed);
    }

    pub fn get_caller_whitelist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_else(|| Vec::new(&env))
    }

    fn require_whitelisted_caller(env: &Env, caller: &Address) {
        let allowed_callers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::CallerWhitelist)
            .unwrap_or_default();
        assert!(allowed_callers.contains(caller), "Caller not authorised");
    }

    pub fn set_token(env: Env, admin: Address, token: Address) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can set token");
        env.storage().instance().set(&DataKey::Token, &token);
    }

    pub fn donate(env: Env, donor: Address, amount: i128) {
        donor.require_auth();
        assert!(amount > 0, "Donation must be positive");

        let mut balance: i128 = env
            .storage()
            .instance()
            .get(&DataKey::FundBalance)
            .unwrap_or(0);
        balance += amount;
        env.storage()
            .instance()
            .set(&DataKey::FundBalance, &balance);

        let mut donor_total: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::DonorTotal(donor.clone()))
            .unwrap_or(0);
        donor_total += amount;
        env.storage()
            .persistent()
            .set(&DataKey::DonorTotal(donor.clone()), &donor_total);

        env.events()
            .publish((DONATE, symbol_short!("fund")), (donor, amount));
    }

    pub fn apply_for_scholarship(
        env: Env,
        student: Address,
        amount_requested: i128,
    ) -> u64 {
        student.require_auth();
        assert!(amount_requested > 0, "Amount must be positive");

        let app_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ApplicationCount)
            .unwrap_or(0);

        let application = ScholarshipApplication {
            id: app_id,
            student: student.clone(),
            amount_requested,
            status: 0,
            applied_at: env.ledger().timestamp(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::Application(app_id), &application);

        env.storage()
            .instance()
            .set(&DataKey::ApplicationCount, &(app_id + 1));

        env.events()
            .publish((APPLY, symbol_short!("stud")), (student, app_id));

        app_id
    }

    pub fn approve_application(env: Env, admin: Address, app_id: u64) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can approve");

        let mut app: ScholarshipApplication = env
            .storage()
            .persistent()
            .get(&DataKey::Application(app_id))
            .expect("Application not found");

        assert!(app.status == 0, "Application already processed");
        app.status = 1;

        env.storage()
            .persistent()
            .set(&DataKey::Application(app_id), &app);

        env.events()
            .publish((APPROVE, symbol_short!("app")), app_id);
    }

    pub fn reject_application(env: Env, admin: Address, app_id: u64) {
        admin.require_auth();
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(admin == stored_admin, "Only admin can reject");

        let mut app: ScholarshipApplication = env
            .storage()
            .persistent()
            .get(&DataKey::Application(app_id))
            .expect("Application not found");

        assert!(app.status == 0, "Application already processed");
        app.status = 2;

        env.storage()
            .persistent()
            .set(&DataKey::Application(app_id), &app);
    }

    pub fn distribute_scholarship(env: Env, caller: Address, app_id: u64) {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(caller == stored_admin, "Only admin can distribute");

        let app: ScholarshipApplication = env
            .storage()
            .persistent()
            .get(&DataKey::Application(app_id))
            .expect("Application not found");

        assert!(app.status == 1, "Application not approved");

        let mut balance: i128 = env
            .storage()
            .instance()
            .get(&DataKey::FundBalance)
            .unwrap_or(0);
        assert!(balance >= app.amount_requested, "Insufficient fund balance");

        balance -= app.amount_requested;
        env.storage()
            .instance()
            .set(&DataKey::FundBalance, &balance);

        env.events()
            .publish((DISTRIBUTE, symbol_short!("stud")), (app.student, app.amount_requested));
    }

    /// Disburses scholarship funds to a list of recipients after the selection
    /// period closes. Only the designated admin may call this. Each recipient
    /// receives the corresponding amount from the fund's token balance. The
    /// total must not exceed the recorded fund balance, otherwise the call
    /// fails with an over-disbursement error.
    pub fn disburse(env: Env, caller: Address, recipients: Vec<Address>, amounts: Vec<i128>) {
        caller.require_auth();
        Self::require_whitelisted_caller(&env, &caller);
        let stored_admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        assert!(caller == stored_admin, "Only admin can disburse");

        assert!(
            recipients.len() == amounts.len(),
            "Recipients and amounts length mismatch"
        );
        assert!(recipients.len() > 0, "Recipient list is empty");

        let mut total: i128 = 0;
        for i in 0..amounts.len() {
            let amount = amounts.get(i).unwrap();
            assert!(amount > 0, "Disbursement amount must be positive");
            total += amount;
        }

        let mut balance: i128 = env
            .storage()
            .instance()
            .get(&DataKey::FundBalance)
            .unwrap_or(0);
        assert!(total <= balance, "Over-disbursement: exceeds fund balance");

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .expect("Token not configured");
        let token_client = token::Client::new(&env, &token_addr);

        for i in 0..recipients.len() {
            let recipient = recipients.get(i).unwrap();
            let amount = amounts.get(i).unwrap();
            token_client.transfer(&env.current_contract_address(), &recipient, &amount);
            env.events()
                .publish((DISBURSE, symbol_short!("stud")), (recipient, amount));
        }

        balance -= total;
        env.storage()
            .instance()
            .set(&DataKey::FundBalance, &balance);
    }

    pub fn get_fund_balance(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::FundBalance)
            .unwrap_or(0)
    }

    pub fn get_application(env: Env, app_id: u64) -> Option<ScholarshipApplication> {
        env.storage()
            .persistent()
            .get(&DataKey::Application(app_id))
    }

    pub fn get_donor_total(env: Env, donor: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::DonorTotal(donor))
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
