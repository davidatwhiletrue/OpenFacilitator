# OpenFacilitator Agent Notes

## Fast facts

- Monorepo uses `pnpm` workspaces + Turbo (`pnpm-workspace.yaml`, `turbo.json`); use workspace filters instead of `cd`-based flows.
- Runtime/toolchain baseline is Node `>=20` and pnpm `9.x` (root `package.json`).
- There is no root `test` script; tests are package-scoped.

## Verified commands (prefer these)

- Install deps: `pnpm install`
- Run all dev processes: `pnpm dev`
- Run one package in dev:
  - `pnpm --filter @openfacilitator/server dev`
  - `pnpm --filter @openfacilitator/dashboard dev`
- Build all: `pnpm build`
- Build one package: `pnpm --filter @openfacilitator/server build` (same pattern for `@openfacilitator/core`, `@openfacilitator/sdk`, `@openfacilitator/dashboard`)
- Lint/typecheck all: `pnpm lint` (Turbo `lint` depends on `^build`, so this also triggers upstream builds)
- Package tests:
  - `pnpm --filter @openfacilitator/core test`
  - `pnpm --filter @openfacilitator/server test`
  - `pnpm --filter @openfacilitator/sdk test run`
  - `pnpm --filter @openfacilitator/integration-tests test` (safe suite; excludes `*-real*` tests)

## Test and CI gotchas

- Integration real-money tests are opt-in in `packages/integration-tests` (`test:solana`, `test:base`, `test:real`, `test:all`) and can spend real USDC.
- `.husky/pre-commit` runs `pnpm lint`; `.husky/pre-push` runs SDK tests (`pnpm --filter=@openfacilitator/sdk test run`).
- CI (`.github/workflows/integration-tests.yml`) builds SDK, runs SDK unit tests, then runs integration smoke tests.

## Ports and env (docs conflict here)

- Executable defaults in code are: server `5002` (`packages/server/src/index.ts`), dashboard dev `5001` (`apps/dashboard/package.json`).
- Docker compose uses server `3001` and dashboard `3000` (`docker-compose.yml`).
- Use env examples as source of truth for local setup:
  - `packages/server/.env.example` -> copy to `packages/server/.env`
  - `apps/dashboard/.env.example` -> copy to `apps/dashboard/.env.local`
- Dashboard calls API via `NEXT_PUBLIC_API_URL`.

## Architecture map (only high-signal boundaries)

- `packages/server/src/index.ts` is server entrypoint; it initializes DB/auth, starts Express, and starts billing cron.
- `packages/server/src/server.ts` wires route order; tenant resolution is applied near the end via `resolveFacilitator` before `facilitatorRouter`.
- `packages/server/src/db/index.ts` contains substantial schema creation + ad-hoc migration logic and then runs numbered migrations in `packages/server/src/db/migrations/`.
- `packages/core` is chain/payment logic consumed by server + dashboard + sdk.
- Next.js app router lives under `apps/dashboard/src/app`.

## Editing conventions that matter here

- Formatting is Prettier (`.prettierrc`): semicolons, single quotes, width 100.
- Root `lint` is TypeScript checking (not ESLint); package `lint` scripts are mostly `tsc --noEmit`.
