# Casper Integration Analysis

## Scope and Current State

OpenFacilitator can support Casper, but integration is cross-cutting because chain families are currently hardcoded in several places (`evm`, `solana`, `stacks`).

High-impact files that drive this behavior:

- Core chain/payment flow: `packages/core/src/chains.ts`, `packages/core/src/tokens.ts`, `packages/core/src/facilitator.ts`
- Server settlement/wallet routing: `packages/server/src/routes/facilitator.ts`, `packages/server/src/routes/public.ts`, `packages/server/src/routes/admin.ts`
- DB schema/constraints: `packages/server/src/db/index.ts`, `packages/server/src/db/types.ts`, `packages/server/src/db/facilitators.ts`, `packages/server/src/db/user-preferences.ts`
- SDK network typing/mapping: `packages/sdk/src/networks.ts`, `packages/sdk/src/types.ts`
- Dashboard network/wallet UI: `apps/dashboard/src/components/network-card.tsx`, `apps/dashboard/src/components/networks-section.tsx`, `apps/dashboard/src/components/products-section.tsx`, `apps/dashboard/src/components/urls-section.tsx`, `apps/dashboard/src/lib/api.ts`

No existing Casper references were found in the repo.

## Recommended Phasing

Recommended default: implement **Casper for facilitator payment processing first** (`/supported`, `/verify`, `/settle`, facilitator wallet management, dashboard network config), then optionally extend to subscriptions/refunds/rewards.

Reason: subscriptions/refunds/rewards currently include additional chain-specific constraints and service logic, so shipping all scopes at once raises migration and regression risk.

## Required Integration Steps

### 1) Define Casper x402 behavior and identifiers

- Decide v1 and v2 network identifiers for Casper (to fit existing mapping strategy in core + SDK).
- Decide payment primitive (e.g., signed deploy workflow) and who covers fees.
- Define canonical `paymentPayload` shape for Casper that is compatible with existing `/verify` and `/settle` request format.

### 2) Extend core chain registry and token catalog

Update `packages/core/src/chains.ts`:

- Add Casper mainnet/testnet chain entries.
- Extend `networkToChainId`, `chainIdToNetwork`, `networkToCaip2`, `caip2ToNetwork`.
- Extend network parsing helpers (currently explicitly parse `eip155:`, `solana:`, `stacks:` patterns).
- Add helper guards (e.g., `isCasperChain`, `isCasperNetwork`) similar to Stacks helpers.

Update `packages/core/src/tokens.ts`:

- Add Casper token definitions used for x402 payment requirements.

### 3) Implement Casper verify/settle logic in core

- Add a Casper module (e.g., `packages/core/src/casper.ts`) for:
  - Address/key validation
  - Payload/deploy verification
  - Settlement submission + result parsing
- Wire branch handling in `packages/core/src/facilitator.ts` alongside existing EVM/Solana/Stacks paths.
- Export Casper utilities from `packages/core/src/index.ts`.
- Add Casper SDK dependency to `packages/core/package.json`.

### 4) Add facilitator Casper wallet support in server

Database and types:

- Add `encrypted_casper_private_key` to `facilitators` schema/migration path in `packages/server/src/db/index.ts`.
- Extend facilitator record typings in `packages/server/src/db/types.ts` and update APIs in `packages/server/src/db/facilitators.ts`.

Admin endpoints:

- Add `/api/admin/facilitators/:id/wallet/casper` endpoints (generate/import/get/delete) in `packages/server/src/routes/admin.ts`.
- Include key validation + address derivation + balance retrieval for Casper wallet UX.

### 5) Wire Casper into runtime payment routes

Update `packages/server/src/routes/facilitator.ts`:

- Add Casper network detection.
- Select `encrypted_casper_private_key` during `/settle` for Casper networks.
- Ensure `/supported` output includes Casper kinds/signers as needed.

Update `packages/server/src/routes/public.ts` (free facilitator path):

- Add optional Casper env-backed keys and route branching if free mode should support Casper.

### 6) Update SDK network metadata and parsing

Update `packages/sdk/src/networks.ts`:

- Add Casper network entries (v1/v2 IDs, type, mainnet/testnet metadata).

Update `packages/sdk/src/types.ts`:

- Extend `NetworkType` union with `casper`.

Update any SDK parsing utility that assumes only `eip155:`, `solana:`, `stacks:` namespaces.

### 7) Update dashboard network/wallet UX

- Add Casper network definitions in `apps/dashboard/src/components/network-card.tsx`.
- Add Casper wallet card and API hooks in `apps/dashboard/src/components/networks-section.tsx` and `apps/dashboard/src/lib/api.ts`.
- Add Casper network/token options where resources are configured:
  - `apps/dashboard/src/components/products-section.tsx`
  - `apps/dashboard/src/components/urls-section.tsx`
- Update network docs table in `apps/dashboard/src/components/docs/NetworksTable.tsx`.

### 8) Add/extend tests and focused verification

- Add core tests for chain mapping, CAIP conversion, Casper verify/settle behavior.
- Add server tests for Casper wallet endpoints and `/verify`/`/settle` branch behavior.
- Extend SDK tests for network parsing and validation.

Suggested focused command set:

- `pnpm --filter @openfacilitator/core build`
- `pnpm --filter @openfacilitator/server test`
- `pnpm --filter @openfacilitator/dashboard lint`
- `pnpm --filter @openfacilitator/sdk test run`

## Additional Work If Full Platform Casper Support Is Required

If Casper must also support subscriptions, refunds, and rewards in phase 1, additional changes are required:

- Update chain constraints in DB schema/migrations where chain values are restricted:
  - `user_preferences.preferred_chain`
  - `subscription_payments.chain`
  - any hardcoded unions in server data models/services
- Extend subscription billing logic (`packages/server/src/services/subscription-billing.ts`) and payment client paths.
- Extend refund wallet + claims payout execution (`packages/server/src/services/refund-wallet.ts`, `packages/server/src/services/claims.ts`).
- Revisit type unions currently limited to `base | solana | stacks` in server and dashboard.

## Key Risks and Gotchas

- Network lists are duplicated across core, SDK, and dashboard; updates must stay synchronized.
- Wallet model currently uses one EVM key + dedicated Solana/Stacks keys; Casper introduces a fourth key path.
- Existing exported/self-host config surfaces supported chains/tokens but does not currently include per-chain wallet env conventions for Casper.
- Runtime behavior currently routes by explicit chain-family predicates; missing one branch will cause silent fallback to EVM paths.

## Decision Needed Before Implementation

Choose one of the following scopes before coding:

1. **Phase 1 only**: Casper for facilitator payment processing (`/supported`, `/verify`, `/settle`, facilitator wallet management, dashboard network config).
2. **Full scope**: include subscriptions, refunds, and rewards in the same release.

Recommendation: start with **Phase 1 only**, then ship full-scope expansion after production validation.

## Step 1 Finalized (Casper behavior + identifiers)

This section captures the agreed values for the initial integration step.

### Identifiers (approved)

- `v1 mainnet`: `casper`
- `v1 testnet`: `casper-testnet`
- `v2/CAIP-2 mainnet`: `casper:casper`
- `v2/CAIP-2 testnet`: `casper:casper-test`
- `signers namespace`: `casper:*`

### Payment payload primitive (approved)

Casper payment payload is a **base64-encoded EIP-712 typed message + signature**, not a single fixed authorization struct.

- The facilitator must be generic over typed-message schemas.
- `TransferAuthorization` is one valid schema (e.g., CEP-18 transfer), but not the protocol primitive.
- The primitive is: **typed data envelope + signature**, both transported in payment payload.

Library requirement:

- Use `casper-eip-712` for decoding and signature verification:
  - `https://github.com/davidatwhiletrue/casper-eip-712`

Practical API implication for OpenFacilitator:

- `/verify` must:
  - decode base64 payload,
  - parse EIP-712 typed data,
  - verify signature with `casper-eip-712`,
  - perform requirement-level checks (network/asset/amount/payTo/validity windows) according to the message schema in use.
- `/settle` must execute settlement for the verified typed message, using facilitator fee payer policy, and return deploy hash plus execution status.

### Settlement and fee policy (approved)

- **Fee model**: facilitator covers gas.
- **Settlement completion contract**: settlement waits for on-chain confirmation and returns:
  - deploy hash / transaction id
  - execution result: `processed` or `failed`

### Scope (approved)

- Phase 1 includes **payment flows only**:
  - supported networks/kinds exposure
  - verify
  - settle
  - facilitator wallet management + dashboard setup
- Excludes subscriptions, refunds, and rewards.

### Files to update for Step 1 contract wiring

- Core identifiers/parsing and Casper branch points:
  - `packages/core/src/chains.ts`
  - `packages/core/src/facilitator.ts`
  - `packages/core/src/index.ts`
  - `packages/core/src/casper.ts` (new)
  - `packages/core/package.json` (add `casper-eip-712` dependency)
- SDK network metadata/types:
  - `packages/sdk/src/networks.ts`
  - `packages/sdk/src/types.ts`
- Server payment route branching (verify/settle and supported metadata):
  - `packages/server/src/routes/facilitator.ts`
  - `packages/server/src/routes/public.ts`
- Dashboard network catalogs/documentation:
  - `apps/dashboard/src/components/network-card.tsx`
  - `apps/dashboard/src/components/docs/NetworksTable.tsx`
