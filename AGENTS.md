# AGENTS.md — expense-tracker-backend

Read this file completely before writing or changing code. These project-specific
rules take precedence over general defaults.

## Project

- Name: `expense-tracker-backend`
- Purpose: NestJS REST API for budgeting, transactions, recurring expenses,
  savings goals, emergency funds, sinking funds, loans, cash-flow forecasts, and
  financial insights.
- Stack: TypeScript, NestJS 11, Prisma 7, PostgreSQL 16, and the Prisma
  PostgreSQL driver adapter (`@prisma/adapter-pg` over `pg`).
- Authentication: JWT with `@nestjs/jwt` and `passport-jwt`; passwords are
  hashed with `bcrypt`.
- Package manager: Yarn. `yarn.lock` is committed; do not introduce a
  `package-lock.json`.

## Setup

```bash
yarn install                 # runs prisma generate through postinstall
docker compose up -d postgres
```

The root `.env` is local configuration and is ignored by Git. Do not overwrite
it or commit it. Add new keys only when they are required and consistent with
the existing configuration. The repository has no `.env.example`.

Prisma reads `DATABASE_URL` through `prisma.config.ts`; the schema is the
directory `src/prisma/`, not a root-level `prisma/` directory.

## Commands

| Task | Command |
|---|---|
| Dev server (watch) | `yarn start:dev` |
| Debug server | `yarn start:debug` |
| Build | `yarn build` |
| Start (production; build first) | `yarn start:prod` |
| Lint | `yarn lint` — includes `--fix` and mutates files |
| Format | `yarn format` |
| Unit tests | `yarn test` |
| Test (watch) | `yarn test:watch` |
| Test (coverage) | `yarn test:cov` |
| Test (e2e) | `yarn test:e2e` — requires a `test/` setup, which is currently absent |
| Typecheck | `yarn exec tsc --noEmit` |
| Prisma client | `yarn prisma generate` |
| Prisma migration | `yarn prisma migrate dev --name <description>` |
| Prisma deploy | `yarn prisma migrate deploy` |
| Prisma Studio | `yarn prisma studio` |

Before declaring an implementation task complete, run `yarn build` and `yarn lint`. Because lint auto-fixes, inspect `git diff` afterward. Never
use `// @ts-ignore` or an eslint-disable comment to hide an underlying issue.

## Feature map

The API is book-scoped: a book owns the balance, transactions, recurring
expenses, goals, emergency-fund activity, sinking funds, loans, allocations, and
analytics below.

- **Authentication and users** — Signup, login, HTTP-only cookie-based JWT
  access authentication, rotating hashed refresh tokens, logout, password
  reset emails, profile updates, and profile-picture upload support. The JWT
  strategy reads `access_token` from cookies; it does not read an
  `Authorization: Bearer` header.
- **Books** — Independent ledgers with currency, monthly income,
  expected-monthly-expense baseline, calculated balance, and cascading records.
- **Transactions and balance** — Income and expense records. Balance is total
  income minus total expenses and is recalculated after changes.
- **Allocation** — Income prioritizes emergency repayment, recurring-expense
  sinking funds, and then goals. Excess income is unallocated; ordinary
  expenses consume that amount oldest-first so spent cash cannot be allocated
  later by reconciliation.
- **Recurring expenses** — Monthly, quarterly, half-yearly, and yearly bills
  with due status, automatic payment posting, and linked sinking funds.
- **Goals and sinking funds** — Deadline-based targets and planned future
  expenses with deposits, progress metrics, and automatic allocation.
- **Emergency funds** — Withdrawals, repayments, outstanding summaries, and
  linked transactions.
- **Loans** — Money lent or borrowed, named counterparties, partial repayments,
  expected payoff dates, due/overdue flags, summaries, and cash-flow forecasts.
  Loan principal changes cash balances but is excluded from ordinary income,
  spending, savings, and spending trends.
- **DPS (deposit pension schemes)** — Fixed monthly installments for a fixed
  tenure, derived due/missed/overdue state, optional quoted or estimated
  maturity, and matured/encashed payouts. Installments post `EXPENSE` and
  payouts post `INCOME` transactions with a `dpsId`; like loan cash they move
  the balance (`dpsCashIn`/`dpsCashOut`) but are excluded from ordinary income,
  spending, savings, and spending trends. Installments are sequential; only the
  latest can be reversed, and the schedule (amount, tenure, start date) is
  locked once one exists. Deleting a DPS reverses all of its installment and
  payout transactions (restoring consumed allocations) in one Prisma
  transaction. DPS transactions can't be edited through transaction
  endpoints. Progress is derived in `src/dps/dps-progress.ts`, by calendar day
  in `APP_TIMEZONE`.
- **Cash flow and analytics** — Daily projections with shortfall detection,
  spending trends, monthly dashboards, category/payment-method breakdowns,
  and yearly trends.
- **Notifications and integrations** — Password-reset and recurring-payment
  emails via Resend, profile images via Cloudinary, and protected cron jobs.

## Directory map

| Path | Purpose |
|---|---|
| `src/main.ts` | Bootstrap, CORS, global validation, response interceptor, exception filter, and Swagger |
| `src/app.module.ts` | Root module and global configuration/throttler registration |
| `src/auth/` | Signup, login, JWT strategy, refresh/logout, and password reset |
| `src/user/` | User accounts |
| `src/book/` | Books/ledgers that own transactions and planning records |
| `src/transaction/` | Income and expense transactions, scoped to a book |
| `src/allocation/` | Automatic income allocation, history, and unallocated-cash reconciliation |
| `src/category/` | System, default, and user categories |
| `src/payment-method/` | System, default, and user payment methods |
| `src/recurring-expense/` | Recurring expense scheduling and posting |
| `src/balance/` | Shared `BalanceService`, used by transaction and recurring-expense flows |
| `src/cash-flow/` | Cash-flow reporting and projections; imports spending-trends services |
| `src/spending-trends/` | Spending trend analytics |
| `src/insights/` | Monthly and yearly financial insights; registered as its own module/controller |
| `src/goals/` | Savings goals and deposits |
| `src/emergency-funds/` | Emergency-fund entries, withdrawals, repayments, and summaries |
| `src/sinking-funds/` | Sinking funds and deposits |
| `src/loans/` | Book-scoped loans, repayments, reversals, summaries, and DTOs |
| `src/dps/` | DPS accounts, installments, payouts, progress helpers, and DTOs |
| `src/email-notification/` | Password-reset email delivery through Resend |
| `src/database/` | Global Prisma service and database module |
| `src/prisma/` | Prisma schema fragments, `schema.prisma`, and migrations |
| `src/common/` | Shared response DTOs, interceptor, exception filter, types, and exports |
| `src/utils/` | Shared utilities |
| `src/cloudinary/` | Profile-image upload integration |
| `src/notification/` | Recurring-payment reminders and notification logs |
| `src/cron/` | Protected daily notification trigger |
| `**/*.spec.ts` | Colocated unit tests and opt-in PostgreSQL integration tests (`*.integration.spec.ts`) |
| `test/` | Intended e2e test location; currently absent |
| `docker-compose.yml` | Local PostgreSQL 16 service and persistent volume |
| `prisma.config.ts` | Prisma 7 schema, datasource, and migration-path configuration |

## Code style and NestJS conventions

- Use TypeScript and avoid introducing `any` in new code.
- Use Prettier (`yarn format`) and ESLint 9 flat config with
  `typescript-eslint` and `eslint-config-prettier`.
- Follow Nest naming: `user.controller.ts`, `user.service.ts`,
  `user.module.ts`, `create-user.dto.ts`, and similar names.
- Keep controllers thin; business logic and Prisma access belong in services.
- Use dependency injection; do not manually construct Nest services.
- Validate external request data with `class-validator` DTOs and the global
  `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, and `transform` are
  enabled). Auth login/refresh/logout currently use body interfaces or selected
  body fields; use DTOs when changing those endpoints.
- Add `@ApiProperty`/`@ApiPropertyOptional` to DTO fields and
  `@ApiOperation`/related decorators to new controller routes.
- Throw Nest `HttpException` subclasses, not generic errors, for request-level
  failures. Preserve the existing global response envelope and exception
  filter.

## Prisma rules

- Prisma schema changes belong in `src/prisma/` and require a migration. Use
  Prisma’s configured schema path; do not create a root `prisma/` directory.
- Commit generated migration directories. Never edit an applied migration.
- Never hand-edit generated Prisma client output.
- `PrismaService` uses `@prisma/adapter-pg` and `DATABASE_URL`.

## Authentication and security

- Keep JWT secrets, `DATABASE_URL`, and `RESEND_API_KEY` in environment
  configuration; never hardcode or log real secrets.
- Passwords must be hashed with `bcrypt.hash` on write and checked with
  `bcrypt.compare` on read. Never store or log plaintext passwords.
- Password-reset email delivery uses Resend. Preserve the existing
  configuration-based key and sender settings; do not hardcode credentials.
- `ThrottlerModule` is globally registered with a 10-request/60-second
  default. The forgot-password route has an explicit 2-request/60-second
  limit. Apply appropriate throttling to any new rate-sensitive public route.
- Validate and authorize ownership of all user- and book-scoped resources.
- Keep income allocation and unallocated-cash consumption in the same Prisma
  transaction as the source transaction, so spent cash cannot be reconciled
  later.

## Loan management rules

- Keep `LENT` (money given to someone) and `BORROWED` (money received) distinct.
  A loan belongs to one book and uses that book's currency. There is no separate
  contact catalog, interest, installment schedule, or opening-balance mode.
- `POST /loans` records a new principal and posts its actual cash movement.
  Repayments are manual entries through `/loans/:id/repayments`; due dates
  never create payments. Amount inputs are positive decimal strings with at
  most two decimal places. Dates are `YYYY-MM-DD`; reject invalid calendar
  dates, future actual payments, repayments before origination, payoff dates
  before origination, and overpayments.
- Derive outstanding amounts and `OPEN`, `PARTIALLY_REPAID`, or `SETTLED`
  status from repayments. Due-today/overdue are separate flags, evaluated by
  server calendar day. Expected dates remain editable after partial payments.
- Loan transactions keep `INCOME`/`EXPENSE` cash direction and a `loanId`.
  Include them in book/historical cash balances and transaction history, but
  exclude them from ordinary income/expense totals, savings, spending trends,
  and expense breakdowns. Monthly cash totals expose `loanCashIn`/`loanCashOut`.
- Lending and repaying borrowed money consume unallocated cash oldest-first;
  record the consumed batches in `AllocationConsumption`. Reversals restore
  exactly those batches without automatically reallocating. Incoming loan
  cash never triggers automatic allocation or creates allocation batches.
- Keep loan, repayment, linked transaction, consumption/reversal, and balance
  writes in one Prisma transaction. Acquire the book's `FOR NO KEY UPDATE`
  lock before reading repayment totals for mutations; re-read the loan after
  locking so concurrent payments/deletions cannot overpay or race.
- Reject direct updates/deletions of loan transactions through transaction
  endpoints. Only person name, notes, and expected payoff date can be edited;
  financial corrections require reversing repayments or deleting a loan with
  no remaining repayment records. Preserve book-deletion cascades.
- Forecast the remaining principal once on its payoff date (incoming for
  `LENT`, outgoing for `BORROWED`); place overdue/due-today balances on the next
  projection day. Settled loans add no projection. Loan receipts do not replace
  estimated salary or change ordinary-spending averages.
- Keep the LoansModule registered in both AppModule and Swagger's explicit
  module list. Preserve cookie authentication and ownership checks on every
  loan, repayment, and referenced payment method.
- Before deployment, apply the loan migration with `yarn prisma migrate deploy`
  and generate the client. Run `yarn test --runInBand` for unit coverage.
  PostgreSQL tests require an explicit disposable `TEST_DATABASE_URL` (or the
  older `LOAN_TEST_DATABASE_URL`) and `yarn test integration --runInBand`; they
  create/drop an isolated schema through
  `src/database/test-database.test-helper.ts` and must never fall back to
  `DATABASE_URL` for connections. Report
  skipped integration tests honestly when no test database is available.

## Git conventions

- Use Conventional Commits: `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, etc.
- Never commit `.env`, `dist/`, `coverage/`, `node_modules/`, or generated
  local artifacts.
- When relevant, describe what changed, why, and how it was tested.

## Agent efficiency

- Preserve unrelated working-tree changes. Inspect before editing overlapping
  files.
- Prefer extending an existing module over creating a new feature module.
- State assumptions briefly and proceed when repository evidence is sufficient.
- End with a short summary of what changed and the verification performed.
