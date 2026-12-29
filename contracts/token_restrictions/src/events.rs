use soroban_sdk::{contracttype, Address, Env};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TransferRestrictionEvent {
    TransferChecked {
        from: Address,
        to: Address,
        amount: i128,
        allowed: bool,
    },
    VestingExceptionAdded {
        vesting_contract: Address,
        elevated_limit: i128,
    },
    VestingExceptionRemoved {
        vesting_contract: Address,
    },
}

pub fn emit_transfer_checked(
    env: &Env,
    from: &Address,
    to: &Address,
    amount: i128,
    allowed: bool,
) {
    env.events().publish(
        ("transfer_restriction", "checked"),
        TransferRestrictionEvent::TransferChecked {
            from: from.clone(),
            to: to.clone(),
            amount,
            allowed,
        },
    );
}

pub fn emit_vesting_exception_added(
    env: &Env,
    vesting_contract: &Address,
    elevated_limit: i128,
) {
    env.events().publish(
        ("transfer_restriction", "vesting_exception_added"),
        TransferRestrictionEvent::VestingExceptionAdded {
            vesting_contract: vesting_contract.clone(),
            elevated_limit,
        },
    );
}

pub fn emit_vesting_exception_removed(env: &Env, vesting_contract: &Address) {
    env.events().publish(
        ("transfer_restriction", "vesting_exception_removed"),
        TransferRestrictionEvent::VestingExceptionRemoved {
            vesting_contract: vesting_contract.clone(),
        },
    );
}
