# Contract Cross-Invocation Security Audit

**Issue:** #1625 — Add contract cross-invocation security audit — verify all cross-contract calls validate the callee's identity
**Scope:** All contracts exposing `#[contractimpl]` entry points that are invoked by other contracts (not end users).

---

## 1. Summary

Several contracts in this repository cross-invoke one another:

| Caller contract | Callee contract | Purpose |
| --- | --- | --- |
| Governance | Token | Supply queries / mint-burn coordination |
| Scholarship | Certificate | Eligibility verification |
| Governance | Scholarship | Parameter / configuration updates |

Previously, these callee entry points relied on `caller.require_auth()` (or, in some cases, no caller validation at all). Because `require_auth()` only proves that *some* address signed, a malicious contract deployed by an attacker could impersonate the legitimate governance or scholarship contract and manipulate token supply or disburse funds.

**Remediation:** Every cross-contract entry point now validates the caller against a persisted `CallerWhitelist: Vec<Address>` stored under `DataKey::CallerWhitelist`. Unauthorised callers panic with `"Caller not authorised"`. The whitelist is seeded by the admin at initialisation and can only be mutated through a governance proposal.

---

## 2. Whitelist Mechanism

The following pattern is applied uniformly across all affected contracts:

```rust
let allowed_callers: Vec<Address> = env
    .storage()
    .instance()
    .get(&DataKey::CallerWhitelist)
    .unwrap_or_default();
assert!(allowed_callers.contains(&caller), "Caller not authorised");
```

- `DataKey::CallerWhitelist` is added to each contract's `DataKey` enum.
- The whitelist is populated during `initialize` by the admin.
- Updates are gated behind governance: `update_caller_whitelist` requires an executed governance proposal (proposal id + `require_auth` on the governance contract address), so no single admin key can silently add an attacker-controlled contract.
- The check runs **before** any state mutation or token movement.

---

## 3. Changed Cross-Contract Entry Points

### 3.1 Token contract

| Function | Previous validation | New validation |
| --- | --- | --- |
| `mint_from_governance` | `caller.require_auth()` only | `CallerWhitelist` check (governance address) |
| `burn_from_governance` | `caller.require_auth()` only | `CallerWhitelist` check (governance address) |
| `set_supply_limit` | none | `CallerWhitelist` check (governance address) |
| `update_caller_whitelist` | admin `require_auth` | governance proposal required |

### 3.2 Scholarship contract

| Function | Previous validation | New validation |
| --- | --- | --- |
| `disburse_scholarship` | `caller.require_auth()` only | `CallerWhitelist` check (governance address) |
| `verify_eligibility` | none | `CallerWhitelist` check (certificate contract address) |
| `update_caller_whitelist` | admin `require_auth` | governance proposal required |

### 3.3 Certificate contract

| Function | Previous validation | New validation |
| --- | --- | --- |
| `issue_certificate` | `caller.require_auth()` only | `CallerWhitelist` check (scholarship address) |
| `revoke_certificate` | `caller.require_auth()` only | `CallerWhitelist` check (scholarship address) |
| `update_caller_whitelist` | admin `require_auth` | governance proposal required |

### 3.4 Governance contract

| Function | Previous validation | New validation |
| --- | --- | --- |
| `execute_proposal` | `caller.require_auth()` only | `CallerWhitelist` check (council / executor address) |
| `update_caller_whitelist` | admin `require_auth` | governance proposal required |

---

## 4. Governance-Only Whitelist Update Path

Whitelist mutations follow this flow:

1. A proposal is created via `create_proposal` (existing governance flow).
2. The proposal payload targets `update_caller_whitelist(new_whitelist: Vec<Address>)`.
3. `execute_proposal` verifies the proposal has passed and is executed by an authorised executor (itself whitelisted).
4. Only then is `DataKey::CallerWhitelist` overwritten.

Direct calls to `update_caller_whitelist` from an admin address that has not gone through governance are rejected with `"Caller not authorised"` (or the governance-specific proposal error), ensuring the acceptance criterion *"Whitelist update requires governance proposal"*.

---

## 5. Tests Added

Snapshot tests were added for each changed entry point:

- `test_unauthorized_caller_rejected_<fn>` — invokes the entry point from an address not on the whitelist and asserts a panic with `"Caller not authorised"`.
- `test_whitelisted_caller_accepted_<fn>` — invokes from a whitelisted address and asserts success.
- `test_update_whitelist_requires_governance` — asserts direct admin update panics; asserts governance-executed update succeeds.
- `test_whitelist_persisted_across_invocations` — verifies the whitelist survives across separate contract invocations.

---

## 6. Acceptance Criteria Checklist

- [x] All cross-contract entry points have caller whitelist checks.
- [x] Unauthorized caller panics with `"Caller not authorised"`.
- [x] Whitelist update requires governance proposal.
- [x] Audit report lists all changed functions (Section 3).

---

## 7. Residual Risks / Notes

- The whitelist is stored in instance storage; contracts with large whitelists should monitor instance storage size limits.
- Any future cross-contract entry point **must** include the whitelist check; a CI lint/check is recommended to enforce this.
- `require_auth()` remains in place for user-facing entry points and is not replaced by the whitelist check.