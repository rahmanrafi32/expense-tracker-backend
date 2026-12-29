# AGENTS.md — expense-tracker-backend

Read this file completely before writing or changing code. These project-specific
rules take precedence over general defaults.

## Project

- Name: `expense-tracker-backend`
- Purpose: NestJS REST API for budgeting, transactions, wallets and transfers,
  recurring expenses, savings goals, emergency funds, sinking funds, loans,
  cash-flow forecasts, and financial insights.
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

CI runs `eslint` without `--fix`, `prettier --check`, `tsc --noEmit`, a
migration drift check, and the tests with a real PostgreSQL, so a change
to `src/prisma` without a migration fails the build. `prisma` and `dotenv`
are production dependencies: the VM runs `prisma migrate deploy` from the
release.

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
  Deleting a book keeps its transfers' history on the other book (see "Wallet
  and transfer rules"). `GET /books/:id/summaries?include=recurring,dps,emergency`
  returns several summaries in one request, each as its own endpoint returns it.
- **Transactions and balance** — Rows of type `INCOME`, `EXPENSE`,
  `TRANSFER_IN`, `TRANSFER_OUT`, and `OPENING_BALANCE`. Only `INCOME` and
  `EXPENSE` are income and spending; every type moves the balance. Balance is
  money in minus money out and is recalculated after changes.
- **Wallets** — Optional places money sits inside a book (City Bank, bKash,
  Cash), each a payment method added to the book. The first is the main
  wallet; balances come from the book's rows (see "Wallet and transfer
  rules").
- **Transfers** — The user's own money moving between two wallets, in one book
  or across two books, with an optional fee. Neither income nor spending.
- **Allocation** — Income prioritizes emergency repayment, recurring-expense
  sinking funds, and then goals. Excess income is unallocated; ordinary
  expenses consume that amount oldest-first so spent cash cannot be allocated
  later by reconciliation.
  When money arrives, that money pays the sinking-fund shares first and older
  unallocated money covers the rest, so each arrival is credited with what it
  paid for (Insights' `forBills`). Goals then get the same amount as before:
  what arrived, at most the book's unallocated money, taken from the new money
  first.
  A book's unallocated money is the sum of its batches' `unallocatedAmount`;
  `GET /books` and `GET /books/:id` return it as `unallocatedAmount`.
- **Recurring expenses** — Monthly, quarterly, half-yearly, and yearly bills
  with due status, automatic payment posting, and linked sinking funds.
- **Goals and sinking funds** — Deadline-based targets and planned future
  expenses with deposits, progress metrics, and automatic allocation.
- **Emergency funds** — Withdrawals, repayments, outstanding summaries, and
  linked transactions. An entry is `CASH` (an `EXPENSE`/`INCOME` row with a
  category) or `TRANSFER` (money moved to or from a wallet in another book;
  see "Wallet and transfer rules").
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
- **Premiums** — Insurance policies (pension plans included; there is no type)
  paid in fixed premiums (monthly to yearly) for a set number of premiums, with an
  optional maturity date, expected payout, and face amount. Paid, pending, and
  total paid are derived from opening figures (premiums paid before the app)
  plus recorded payments. A premium is normally paid by its linked recurring
  bill (see "Premium rules"); DPS stays separate for bank schemes.
- **Cash flow and analytics** — Daily projections with shortfall detection,
  spending trends, monthly dashboards, category/payment-method breakdowns,
  and yearly trends.
- **Notifications and integrations** — Password-reset and recurring-payment
  emails via Resend, profile images via Cloudinary, and protected cron jobs.

## Directory map

| Path | Purpose |
|---|---|
| `src/main.ts` | Bootstrap and Swagger |
| `src/app.setup.ts` | HTTP setup shared with the tests: `trust proxy`, CORS, cookie parser, and CSRF middleware |
| `src/app.module.ts` | Root module; global configuration and throttler registration, plus the global validation pipe, response interceptor, and exception filter (`APP_PIPE`/`APP_INTERCEPTOR`/`APP_FILTER`) |
| `src/auth/` | Signup, login, JWT strategy, the global `JwtAuthGuard` (`guards/`), refresh/logout, and password reset |
| `src/user/` | User accounts |
| `src/book/` | Books/ledgers that own transactions and planning records; `book-access.ts` (`assertOwnsBook`) checks a user owns a book |
| `src/transaction/` | Transactions of every type, scoped to a book; list filters by wallet and labels transfer legs |
| `src/wallet/` | Book wallets, balances, opening balances, and the wallet guard (`wallet-guard.ts`) and row rules (`wallet-rows.ts`) |
| `src/transfer/` | Transfers between wallets and books, their legs and fee |
| `src/allocation/` | Automatic income allocation, history, and unallocated-cash reconciliation |
| `src/category/` | System, default, and user categories |
| `src/payment-method/` | System, default, and user payment methods; refuses to delete one still in use |
| `src/recurring-expense/` | Recurring expense scheduling and posting |
| `src/balance/` | `BalanceModule`, exporting the one shared `BalanceService`; import the module, never list the service in `providers` |
| `src/cash-flow/` | Cash-flow reporting and projections; imports spending-trends services |
| `src/spending-trends/` | Spending trend analytics |
| `src/insights/` | Monthly and yearly financial insights; registered as its own module/controller |
| `src/goals/` | Savings goals and deposits |
| `src/emergency-funds/` | Emergency-fund entries, withdrawals, repayments, and summaries |
| `src/sinking-funds/` | Sinking funds and deposits |
| `src/loans/` | Book-scoped loans, repayments, reversals, summaries, and DTOs |
| `src/dps/` | DPS accounts, installments, payouts, progress helpers, and DTOs |
| `src/premiums/` | Insurance/pension premiums, their bill link and payment write path (`premium-payments.ts`), progress (`premium-progress.ts`), payouts, and DTOs |
| `src/email-notification/` | Password-reset email delivery through Resend |
| `src/database/` | Global Prisma service, its adapter (`serial-pg-adapter.ts`), database module, and the integration-test schema helper |
| `src/prisma/` | Prisma schema fragments, `schema.prisma`, and migrations |
| `src/common/` | Shared response DTOs, interceptor, exception filter, types, decorators (`@Public()`, `@CurrentUserId()`), CSRF middleware, client ids (`client-id.ts`), and `postedAt` (`posted-at.ts`) |
| `src/utils/` | Shared utilities, including how each transaction type signs the balance (`transaction-sign.ts`) |
| `src/cloudinary/` | Profile-image upload integration |
| `src/notification/` | Recurring-payment reminders and notification logs |
| `src/cron/` | Protected daily notification trigger |
| `**/*.spec.ts` | Colocated unit tests and opt-in PostgreSQL integration tests (`*.integration.spec.ts`) |
| `test/` | Intended e2e test location; currently absent |
| `docker-compose.yml` | Local PostgreSQL 16 service and persistent volume |
| `.github/workflows/deploy-sit.yml` | CI for every branch; builds and deploys the SIT branch to the SIT VM (see `DEPLOYMENT.md`) |
| `scripts/` | VM-side `release.sh` (activate, rollback, list), nightly `backup.sh`, and the `expense-api` systemd unit template |
| `prisma.config.ts` | Prisma 7 schema, datasource, and migration-path configuration |

## Code style and NestJS conventions

- Use TypeScript and avoid introducing `any` in new code.
- Use Prettier (`yarn format`) and ESLint 9 flat config with
  `typescript-eslint` and `eslint-config-prettier`.
- Follow Nest naming: `user.controller.ts`, `user.service.ts`,
  `user.module.ts`, `create-user.dto.ts`, and similar names.
- Keep controllers thin; business logic and Prisma access belong in services.
- Use dependency injection; do not manually construct Nest services.
- Provide a service in exactly one module and export it; consumers import
  that module. Listing another module's service in `providers` creates a second
  instance. `DatabaseModule` and `ConfigModule` are global: don't import them.
- Read configuration through the injected `ConfigService`, not `process.env`.
- Every route requires the `access_token` cookie through the global
  `JwtAuthGuard`; mark intentionally open routes `@Public()`. Don't add
  `@UseGuards(AuthGuard('jwt'))`. Read the caller with `@CurrentUserId()`,
  not `@Req()`. Document routes with `@ApiCookieAuth()`.
- Check that a user owns a book with `assertOwnsBook`
  (`src/book/book-access.ts`; `{ lock: true }` inside a transaction takes the
  book's `FOR NO KEY UPDATE` lock) instead of a hand-written lookup.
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
- Commit generated migration directories. Never edit an applied migration,
  even an uncommitted one: a developer's database may already have it (Prisma
  then reports drift and asks for a reset). Add a new migration instead.
- Never hand-edit generated Prisma client output.
- `PrismaService` uses `DATABASE_URL` through `SerialPrismaPg`
  (`src/database/serial-pg-adapter.ts`), a `@prisma/adapter-pg` wrapper that
  sends each transaction's queries one at a time. Prisma 7 runs an `include`'s
  relation queries together, which `pg` warns about inside a transaction and
  pg 9 will reject (prisma/orm#31112). Use it for any new client, including
  tests; remove it once Prisma fixes this itself.
- Rows that migrations seed (the "Fees & charges" category, the emergency
  repayment category, the fallback repayment method) are looked up by code;
  keep their migrations and ids.

## Authentication and security

- Keep JWT secrets, `DATABASE_URL`, and `RESEND_API_KEY` in environment
  configuration; never hardcode or log real secrets.
- Passwords must be hashed with `bcrypt.hash` on write and checked with
  `bcrypt.compare` on read. Never store or log plaintext passwords.
- Password-reset email delivery uses Resend. Preserve the existing
  configuration-based key and sender settings; do not hardcode credentials.
- `ThrottlerModule` sets a 10-request/60-second default, but the
  `ThrottlerGuard` is applied per route, not globally (a global limit would
  throttle normal app use). Login, signup, and reset-password use the default;
  forgot-password allows 2 per 60 seconds. Add `@UseGuards(ThrottlerGuard)`
  to any new rate-sensitive public route.
- Production runs behind a reverse proxy on the same Azure VM. Limits key on
  `req.ip`, which comes from `X-Forwarded-For` because `trust proxy` is
  `loopback` (`TRUST_PROXY` overrides it; see `src/app.setup.ts`). Without it
  every user shares the proxy's IP and one limit.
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
- Loan and DPS payments accept an optional `postedAt`: the device's timestamp
  (with a time zone) for when the payment was recorded. It sets the time of the
  cash row while `date` stays the payment's calendar date. The server only
  checks that it falls on `date` in some time zone (UTC−12 to UTC+14) and is
  not more than five minutes in the future (`src/common/posted-at.ts`). Never
  work out the user's "today" on the server from a guessed time zone; older
  apps without `postedAt` keep the previous behavior.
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
- Keep the LoansModule registered in AppModule (Swagger documents every
  registered controller). Preserve cookie authentication and ownership checks
  on every loan, repayment, and referenced payment method.
- Before deployment, apply the loan migration with `yarn prisma migrate deploy`
  and generate the client. Run `yarn test --runInBand` for unit coverage.
  PostgreSQL tests require an explicit disposable `TEST_DATABASE_URL` (or the
  older `LOAN_TEST_DATABASE_URL`) and `yarn test integration --runInBand`; they
  create/drop an isolated schema through
  `src/database/test-database.test-helper.ts` and must never fall back to
  `DATABASE_URL` for connections. Report
  skipped integration tests honestly when no test database is available.

## Premium rules

- **One write path.** A premium payment is a `PremiumPayment` linked to the
  cash row that paid it: the bill's `EXPENSE` row or, for a `TRANSFER` bill,
  the outgoing leg. `RecurringExpenseService.markPaid` (both kinds) and
  `POST /premiums/:id/payments` record it with `premiumForBill` /
  `recordPremiumPayment` (`src/premiums/premium-payments.ts`) in the same
  database transaction, after the book lock. Those are plain functions so the
  recurring module never depends on the premiums module; `PremiumsModule`
  imports `RecurringExpenseModule`.
- **The bill.** A premium either creates its bill (`insertInTx`; a non-monthly
  `EXPENSE` bill gets its sinking fund as usual) or attaches an existing one,
  whose amount and frequency must match. Attaching imports the bill's earlier
  rows as `IMPORTED` payments; opening figures come from `paidSoFarCount` /
  `paidSoFarAmount` minus what the app holds. The bill's amount and frequency
  change only from the premium (`syncFromPremiumInTx`). Detaching drops the
  imported payments.
- **Due dates.** A premium paid through a bill is due when the bill is (the user may pay on
  the 16th although the policy's dates are the 1st); without one it follows the policy's
  schedule. `premiumProgress` takes the bill for this; pass it wherever progress is shown.
- **Grace period.** Without a bill, due dates are the insurer's (`firstDueDate` plus whole periods). A
  premium is overdue only after `graceDays` (default 30, or 15 for monthly) past its due date;
  until then it is still due (`isInGrace`, `graceEndsOn`). Its linked bill shows `OVERDUE`
  only after the same grace (`premium.graceDays` on the bill).
- **Ended bills.** Once a premium is paid up or paid out its bill gets
  `endedAt`: it can't be marked paid and is skipped by the summary, cash flow,
  reminders, and sinking-fund allocation. A reversal or reopening clears it.
  Cash flow caps a premium bill's projected payments at the premiums left.
- **Reversal.** Only the latest `RECORDED` payment can be reversed
  (`DELETE /premiums/:id/payments/:paymentId`): it deletes the row (or the
  whole transfer), gives back consumed unallocated money, restores the bill's
  due date, and puts the sinking fund's saved money and cycle back from the
  payment's snapshot, first releasing automatic deposits made since
  (`releaseFundDepositsSince`). Premium rows can't be changed or deleted
  through `/transactions` or `DELETE /transfers/:id`. Transaction rows (both legs of a transfer
  that paid one) and transfer details name their premium (`premium`) so apps can hide those
  actions.
- **Payout.** `POST /premiums/:id/close` (`MATURED` not before `maturityDate`,
  or `SURRENDERED`) posts an `INCOME` row with `premiumPayoutId`. Like DPS
  payouts it moves the balance but is excluded from ordinary income, savings,
  and trends (`premiumCashIn` in monthly overviews) and is never allocated.
  Premium payments themselves stay ordinary bills (fixed spending).

## Wallet and transfer rules

- **Which wallet a row is in.** A book with no wallets works as before. The
  book's first wallet is its main wallet (`isMain`, `startsAt` null): the
  account the book already was, holding all history. A later wallet starts
  when it is added (`startsAt`). A row belongs to a non-main wallet when it
  uses that wallet's payment method and is dated on or after `startsAt`;
  every other row (other methods, no method, or earlier dates) belongs to the
  main wallet. Use `walletRowsWhere`, `mainWalletRowsWhere`, and `walletOfRow`
  in `src/wallet/wallet-rows.ts`; don't re-implement the rule.
- **Balances.** A wallet's balance is the signed sum of its rows, and the
  wallets always add up to `bookTotalAmount` (archived wallets included). Sign
  rows with `src/utils/transaction-sign.ts` (`signedAmount`, `isMoneyIn`,
  `MONEY_IN_TYPES`); never assume a row is `INCOME` or `EXPENSE`.
- **Income and spending.** `TRANSFER_IN`, `TRANSFER_OUT`, and
  `OPENING_BALANCE` move cash and count in opening, closing, running, and
  cash-flow balances, but are never income, spending, savings, categories, or
  spending trends. Monthly overviews list transfers to and from other books
  (`movedOut`, `movedIn`). A transfer's fee is an ordinary expense.
- **Opening balance.** Only a non-main wallet has one: the money already in it
  when it was added, stored as one `OPENING_BALANCE` row at `startsAt`. Change
  it with `PATCH /wallets/:id` (`0` removes the row), never through
  transaction endpoints.
- **Wallet guard.** Every write that puts a row in a book with a payment
  method (transactions, loans, DPS, emergency entries, recurring mark-paid,
  transfers) calls `assertWalletTakesRow` (`src/wallet/wallet-guard.ts`) in
  its database transaction. It rejects a row dated before its wallet started
  and a new row in an archived wallet, and returns the date to save: a row up
  to five minutes before the start (a phone clock behind) and a date-only
  loan or DPS payment from the day the wallet was added are moved to
  `startsAt`. Edits that keep a row where it already was are allowed.
- **Archive and delete.** The main wallet can't be archived and has no opening
  balance; it can be deleted only as the book's last wallet, which turns
  wallets off. A non-main wallet can be archived only at a zero balance and
  deleted only while it holds nothing but its opening balance. An archived
  wallet can't be the default. A payment method can't be deleted while a
  wallet, transfer, transaction, or emergency entry uses it.
- **Transfers.** Both sides must be active wallets of books the user owns,
  with the same currency, and different wallets. Amount is greater than zero;
  fee is zero or more; `date` is a timestamp with a time zone. A transfer
  posts a `TRANSFER_OUT` and a `TRANSFER_IN` leg and, with a fee, an `EXPENSE`
  in the "Fees & charges" category from the source wallet
  (`feeTransactionId`). Lock both books `FOR UPDATE` in id order, and keep the
  transfer, legs, fee, allocation, and balances in one Prisma transaction.
- **Transfers and allocation.** Inside one book a transfer neither allocates
  nor uses unallocated money (only its fee does). Across books, leaving an
  `ESCROW` book uses unallocated money like an expense, and arriving in a book
  allocates when `autoAllocate` (default: the target is `ESCROW`). An
  emergency repayment it makes is recorded on the target wallet, without an
  extra income row. Deposits made by an allocation are linked to it
  (`reserveAllocationId`) so `undoAllocation` can reverse them.
- **Emergency transfers.** `POST /emergency` with `kind: 'TRANSFER'` records
  a withdrawal (`walletId` → `transferToWalletId`) or repayment
  (`transferFromWalletId` → `walletId`) as an ordinary transfer to or from a
  wallet in **another** book, with no category and no income or expense row
  (`TransferService.createInTx`). A withdrawal is owed as soon as the money
  moves: its entry is linked to the outgoing leg (`emergencyFundId`), and the
  amount doesn't use the savings book's unallocated money (`emergencyWithdrawal`;
  a fee still does). A repayment is at most what's owed; the incoming leg's
  allocation writes it, as for any transfer into an `ESCROW` book. Deleting the
  entry deletes its whole transfer, and deleting the transfer deletes the
  entry (`removeInTx`). Entries and transfer details say which they are
  (`kind`, `transfer`; `emergency`). The apps record only transfer entries;
  cash entries stay accepted for older app versions. Deleting a cash entry's
  expense or income row through `DELETE /transactions/:id` deletes the entry
  too (the relation only clears the link), so the fund never counts money that
  no longer moved.
- **Editing and deleting.** Transfer legs and opening rows can't be changed or
  deleted through `/transactions/:id`. On a fee row only `categoryId` and
  `remark` can change; it goes with its transfer. `DELETE /transfers/:id`
  undoes the allocation of the incoming leg, gives back the unallocated money
  the outgoing leg and fee used, deletes the fee and the transfer (the legs
  cascade), and recalculates both books.
- **Lists.** `GET /transactions` accepts `walletId` (the exact rows behind that
  wallet's balance, main wallet included) and `type=TRANSFER` (both
  directions). Without `walletId`, a transfer inside the book is listed once,
  as its outgoing leg, and counts as no change in the running balance. Rows
  carry `wallet` (`{ id, name }` or null) and `transfer` (direction and the
  other side's book and wallet names).
- **List speed.** `GET /transactions` fills the first screen of a book, so it
  makes few trips to the database. Everything a row names (category, loan, DPS,
  premium, transfer) comes from one joined query, `loadTransactionLabels`
  (`src/transaction/transaction-labels.ts`); add new labels there, never as a
  Prisma `include`, which sends one query per relation. Queries that don't need
  each other's results run together with `Promise.all`.
- **Deleting a book.** In one database transaction: lock the book, copy its
  name to `deletedFromBookName` / `deletedToBookName` on its transfers, delete
  it (its legs, fee rows, and wallets cascade), then delete transfers left with
  no book on either side. The other book keeps its leg and can still name
  where the money went or came from.
- **Client ids.** Wallets and transfers accept a client-generated `id`; a
  repeated create, even one sent at the same time, returns the record already
  made (`createWithClientId`).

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
