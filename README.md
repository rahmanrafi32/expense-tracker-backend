# Expense Tracker Backend

REST API for personal budgeting, transaction tracking, wallets and transfers, recurring bills, savings goals, emergency funds, sinking funds, loans, cash-flow forecasting, and financial insights.

Built with NestJS, TypeScript, PostgreSQL, and Prisma. The API is organized around a user's financial **books**: each book represents a budget, account, or spending plan with its own currency, balance, income, expenses, and planning features.

## Highlights

- HTTP-only cookie-based JWT authentication with rotating, hashed refresh tokens
- User profiles and account lifecycle management
- Multiple books with currencies: `USD`, `EUR`, `GBP`, `BDT`, and `INR`
- Income and expense transactions with automatic balance recalculation
- Wallets inside a book (bank, mobile wallet, cash) with their own balances,
  and transfers between wallets and books, with an optional fee
- Automatic income allocation with emergency repayment, recurring-bill
  funding, goal funding, and unallocated-cash tracking
- Cursor-based pagination for transactions and emergency-fund entries
- System, default, and user-owned categories and payment methods
- Recurring expenses with due dates, normalized monthly costs, and automatic payment posting
- Savings goals and sinking funds with deposits and progress metrics
- Emergency-fund withdrawals, repayments, linked transactions, and summaries
- Loans lent and borrowed, partial repayments, payoff dates, and overdue summaries
- Projected cash-flow timelines with shortfall detection
- Monthly dashboards and yearly financial insights
- Spending-trend analysis and protected daily recurring-payment reminders
- Cloudinary profile-picture uploads and cron-triggered notifications
- Global validation, response normalization, centralized errors, CORS, and Swagger

## Technology

| Area | Technology |
| --- | --- |
| Runtime | Node.js |
| Framework | NestJS 11 |
| Language | TypeScript |
| Database | PostgreSQL 16 |
| ORM and migrations | Prisma 7 |
| Authentication | Passport JWT, bcrypt |
| Documentation | Swagger / OpenAPI |
| Package manager | Yarn |

## Quick start

### Prerequisites

- Node.js 20+ recommended
- Yarn
- Docker Desktop (recommended for local PostgreSQL)

### Install and configure

```bash
yarn install
```

Create a `.env` file in the project root:

```env
DATABASE_URL="postgresql://expense_user:expense_password@localhost:5432/expense_tracker?schema=public"

POSTGRES_USER=expense_user
POSTGRES_PASSWORD=expense_password
POSTGRES_DB=expense_tracker

PORT=3000
JWT_SECRET="replace-this-with-a-long-random-secret"
JWT_EXPIRATION_TIME="1d"
JWT_REFRESH_TOKEN_EXPIRATION=7

# Required when using the related integrations/routes
RESEND_API_KEY="your-resend-api-key"
MAIL_FROM="HisabWise <no-reply@example.com>"
CLOUDINARY_CLOUD_NAME="your-cloud-name"
CLOUDINARY_API_KEY="your-cloudinary-key"
CLOUDINARY_API_SECRET="your-cloudinary-secret"
CRON_SECRET="your-cron-secret"
```

`DATABASE_URL` is required. `PORT` defaults to `3000`; the JWT secret defaults to a development placeholder if omitted, so set it in every non-local environment.

### Start PostgreSQL, migrate, and run

```bash
docker compose up -d postgres
yarn prisma migrate deploy

# Development
yarn start:dev

# Production
yarn build
yarn start:prod
```

The API is available at `http://localhost:3000`. Swagger UI is available at `http://localhost:3000/api/docs`.

## Response format

Successful endpoints use a global response envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "OK",
  "data": {}
}
```

Errors use the same top-level structure:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Validation failed",
  "data": {}
}
```

Unless noted otherwise, protected endpoints authenticate through cookies set by
the auth endpoints. Clients must send cookies on API requests (for example,
`credentials: 'include'` in browser fetch requests):

```http
Cookie: access_token=<access-token>; refresh_token=<refresh-token>
Content-Type: application/json
```

IDs are UUIDs. Dates use ISO 8601 strings.

## Authentication API

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/auth/signup` | Public | Register a user |
| `POST` | `/auth/login` | Public | Validate credentials and issue tokens |
| `POST` | `/auth/refresh` | Public | Rotate a refresh token |
| `POST` | `/auth/logout` | Auth cookie | Revoke the refresh token and clear auth cookies |

Signup body:

```json
{
  "firstName": "Jane",
  "lastName": "Doe",
  "email": "jane@example.com",
  "password": "P@ssw0rd!",
  "profilePic": "https://example.com/avatar.jpg",
  "address": "Dhaka, Bangladesh",
  "phoneNumber": "+8801712345678",
  "country": "Bangladesh"
}
```

Password must be at least six characters and contain a special character. Email addresses must be valid and unique.
Signup returns the same `201` reply, with no user data, whether or not the email
is already registered, so the endpoint can't be used to find out who has an
account. Login likewise takes the same time for an unknown email as for a wrong
password.

Login body:

```json
{ "email": "jane@example.com", "password": "P@ssw0rd!" }
```

Login sets `access_token` and `refresh_token` as HTTP-only cookies. The access
cookie is used for protected requests; the refresh cookie is scoped to `/auth`
and is used only by the refresh and logout endpoints. Refresh-token requests
do not use a request body:

```http
Cookie: refresh_token=<refresh-token>
```

Refresh tokens are stored as SHA-256 hashes, expire after `JWT_REFRESH_TOKEN_EXPIRATION` days (default `7`), and are rotated on refresh.

## User API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/user/me` | Get the signed-in user |
| `PATCH` | `/user/me` | Partially update the signed-in user's profile fields (not email or password) |
| `DELETE` | `/user/me` | Delete the signed-in user and related data |

Passwords are never returned. User deletion cascades related books, tokens, categories, and payment methods according to the data model.

## Books API

Books are the parent resource for transactions and most planning features. `bookTotalAmount` is calculated from all cash-in transactions minus all cash-out transactions, including loan movements, transfers, and wallet opening balances. Ordinary income/spending reports exclude loan principal, transfers, and opening balances.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/books/create` | Create a book |
| `GET` | `/books?userId=<userId>` | List books for a user |
| `GET` | `/books/:id` | Get a book |
| `PATCH` | `/books/:id` | Update name, currency, or monthly income |
| `DELETE` | `/books/:id` | Delete a book and related records; the other side of its transfers is kept and still names this book |

Create body:

```json
{
  "name": "Monthly Budget",
  "userId": "00000000-0000-4000-8000-000000000000",
  "currency": "BDT",
  "monthlyIncome": 51700
}
```

Supported currencies are `USD`, `EUR`, `GBP`, `BDT`, and `INR`.

## Transactions API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/transactions/add` | Create an income or expense |
| `GET` | `/transactions?bookId=<bookId>&cursor=<cursor>&limit=<limit>` | List transactions and totals |
| `GET` | `/transactions/:id` | Get one transaction |
| `PATCH` | `/transactions/:id` | Update transaction fields |
| `DELETE` | `/transactions/:id` | Delete a transaction |

Create body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000000",
  "type": "EXPENSE",
  "date": "2026-08-06",
  "amount": 450,
  "remark": "Groceries",
  "category": "Food",
  "paymentMethod": "Debit Card"
}
```

`type` is `INCOME` or `EXPENSE`. Category and payment-method names resolve against shared and user-owned records; missing names can be created automatically. List responses are newest-first and include paginated results, `nextCursor`, `totalIncome`, and `totalExpense`. The default page size is `20`. Create, update, and delete operations recalculate the book balance.

Lists also contain the rows that wallets and transfers create: `TRANSFER_IN`, `TRANSFER_OUT`, and `OPENING_BALANCE`. They move the balance but are never in `totalIncome` or `totalExpense`. Each row has `wallet` (`{ id, name }`, or `null` while the book has no wallets) and, for a transfer leg, `transfer` (`direction` and the other side's book and wallet names). Filters:

- `walletId=<walletId>` returns exactly the rows behind that wallet's balance, main wallet included;
- `type=TRANSFER` returns transfer legs in both directions.

Without `walletId`, a transfer inside one book is listed once, as its outgoing leg. A row dated before its wallet was added, or a new row in an archived wallet, is rejected. Transfer legs and opening balances can't be updated or deleted here; on a transfer's fee row only `categoryId` and `remark` can change.

## Categories API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/categories` | Get system, default, and user categories |
| `GET` | `/categories?isIncome=true` | Filter available categories by income flag |
| `GET` | `/categories/user-specific` | Get current user's categories |
| `GET` | `/categories/default` | Get shared default categories |
| `GET` | `/categories/system` | Get read-only system categories |
| `GET` | `/categories/system-expenses` | Get expense/sinking-fund categories |
| `POST` | `/categories` | Create a custom category |
| `PUT` | `/categories/:id` | Rename a custom category |
| `DELETE` | `/categories/:id` | Delete a custom category |

Body: `{ "name": "Subscriptions" }`. Names are limited to 50 characters. System/default categories cannot be modified, and categories referenced by transactions cannot be deleted.

## Payment-method API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/payment-methods` | Get system, default, and user methods |
| `GET` | `/payment-methods/user-specific` | Get custom user methods |
| `POST` | `/payment-methods` | Create a custom method |
| `PUT` | `/payment-methods/:id` | Rename a custom method |
| `DELETE` | `/payment-methods/:id` | Delete a custom method |

Body: `{ "name": "Mobile Banking" }`. Names are limited to 50 characters. System/default methods are protected, and a method used by a transaction, wallet, transfer, or emergency entry cannot be deleted.

## Wallets API

A wallet is a payment method added to a book, so the book can show where its money is (City Bank, bKash, Cash). Wallets are optional; a book without them works as before.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/wallets?bookId=<bookId>&includeArchived=<bool>` | The book's wallets with balances, and their `total` |
| `POST` | `/wallets` | Add a payment method to a book as a wallet |
| `PATCH` | `/wallets/:id` | Change `kind`, `isDefault`, `sortOrder`, `archived`, or `openingBalance` |
| `DELETE` | `/wallets/:id` | Delete a wallet that holds nothing but its opening balance, or the book's last (main) wallet |

Create body:

```json
{
  "id": "3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c",
  "bookId": "00000000-0000-4000-8000-000000000000",
  "paymentMethodId": "00000000-0000-4000-8000-000000000002",
  "kind": "MFS",
  "openingBalance": "500.00",
  "isDefault": false
}
```

- The book's first wallet is its **main wallet**: the account the book already was. It holds all existing history and takes no opening balance.
- A later wallet starts when it is added. `openingBalance` is the money already in it, recorded as one `OPENING_BALANCE` row; it raises the book by that amount but is not income. `PATCH` with `"openingBalance": "0"` removes it.
- A row is in a non-main wallet when it uses that wallet's payment method and is dated on or after the wallet started. Every other row is in the main wallet. Wallet balances always add up to the book balance, archived wallets included.
- Only a non-main wallet with a zero balance can be archived. The main wallet can't be archived, and can only be deleted as the book's last wallet.
- `kind` is `BANK`, `MFS` (bKash, Nagad), `CASH` or `OTHER` (the default). It is set per book, shown as the wallet's icon, and doesn't change how money is counted.
- `id` is optional and client-generated; sending the same create again returns the wallet already created.

## Transfers API

A transfer moves your own money between two wallets, in one book or across two books. It is neither income nor spending.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/transfers` | Create a transfer |
| `GET` | `/transfers/:id` | Both sides (book and wallet names), amount, fee, date, and remark |
| `DELETE` | `/transfers/:id` | Delete a transfer and its fee, undo what it did to allocation, and recalculate both books (`204`) |

Create body:

```json
{
  "id": "6b1d0c2e-1f7a-4f3e-9b8d-2c4a5e6f7a8b",
  "fromBookId": "00000000-0000-4000-8000-000000000000",
  "fromPaymentMethodId": "00000000-0000-4000-8000-000000000002",
  "toBookId": "00000000-0000-4000-8000-000000000000",
  "toPaymentMethodId": "00000000-0000-4000-8000-000000000003",
  "amount": "2000.00",
  "fee": "10.00",
  "date": "2026-12-02T11:00:00.000+06:00",
  "remark": "Top-up"
}
```

- Both sides must be active wallets in books you own, in the same currency, and different wallets. `amount` is greater than zero and `fee` is zero or more. `date` is a timestamp with a time zone.
- A transfer posts a `TRANSFER_OUT` row in the source wallet and a `TRANSFER_IN` row in the target wallet. A fee is an ordinary expense from the source wallet, in the built-in "Fees & charges" category.
- Inside one book the book balance doesn't change, except by the fee. Across books the source goes down and the target goes up.
- Money arriving in another book is allocated when `autoAllocate` is true (default: when the target book is `ESCROW`). Money leaving an `ESCROW` book uses its unallocated money first, like an expense. Deleting the transfer reverses both.
- When a book is deleted, its transfers keep its name, and the other book keeps its side.
- `id` is optional and client-generated; sending the same create again returns the transfer already created.

## Recurring-expense API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/recurring-expense` | Create a recurring expense |
| `GET` | `/recurring-expense?bookId=<bookId>` | List bills with derived fields |
| `GET` | `/recurring-expense/summary?bookId=<bookId>` | Get summary statistics |
| `GET` | `/recurring-expense/:id` | Get one bill |
| `PATCH` | `/recurring-expense/:id` | Update a bill |
| `PATCH` | `/recurring-expense/:id/mark-paid` | Post payment and advance due date |
| `DELETE` | `/recurring-expense/:id` | Delete a bill |

Create body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000000",
  "name": "Internet Bill",
  "amount": 1200,
  "frequency": "MONTHLY",
  "category": "Internet",
  "paymentMethod": "Bank Transfer",
  "nextDueDate": "2026-08-15T00:00:00.000Z"
}
```

Frequencies are `MONTHLY`, `QUARTERLY`, `HALF_YEARLY`, and `YEARLY`. Listing returns `monthlyEquivalent` and `daysUntilDue`; status is derived as `OVERDUE`, `UNPAID`, or `PAID`. Marking a bill paid creates a linked expense transaction, advances its due date, and recalculates the book balance.

## Goals API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/goals` | Create a savings goal |
| `GET` | `/goals?bookId=<bookId>` | List goals with progress metrics |
| `GET` | `/goals/:id` | Get a goal and deposits |
| `PATCH` | `/goals/:id` | Update goal details |
| `POST` | `/goals/:id/deposits` | Add a deposit |
| `DELETE` | `/goals/deposits/:depositId` | Remove a deposit |
| `DELETE` | `/goals/:id` | Delete a goal |

Goal body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000000",
  "name": "Annual Vacation",
  "targetAmount": 50000,
  "deadline": "2026-12-31T00:00:00.000Z",
  "icon": "plane"
}
```

Responses include progress percentage, remaining amount, months remaining, monthly amount needed, and deposits. Deposits cannot exceed the target; removing a deposit reverses the saved amount. The default icon is `target`.

## Emergency-fund API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/emergency` | Add a withdrawal or repayment |
| `GET` | `/emergency?bookId=<bookId>&cursor=<cursor>&limit=<limit>` | List entries, newest-first |
| `GET` | `/emergency/summary?bookId=<bookId>` | Get borrowed, repaid, and owed totals |
| `DELETE` | `/emergency/:id` | Delete an entry and linked transaction |

Create body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000000",
  "type": "WITHDRAWAL",
  "amount": 3000,
  "remark": "Medical expense",
  "category": "Health",
  "date": "2026-08-06"
}
```

Types are `WITHDRAWAL` and `REPAYMENT`. Withdrawals create linked `EXPENSE` transactions; repayments create linked `INCOME` transactions. Repayment amounts cannot exceed the outstanding amount. Default page size is `20`.

## Loan management

Apply the new migration before using the loan endpoints:

```bash
yarn prisma migrate deploy
yarn prisma generate
```

Loan endpoints require the existing `access_token` authentication cookie and are documented at `/api/docs`.

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/loans` | Record a new loan and its initial cash movement |
| GET | `/loans?bookId=<uuid>` | List loans; optional `direction`, `status`, `search`, `offset`, `limit` |
| GET | `/loans/summary?bookId=<uuid>` | Outstanding and overdue receivables/payables |
| GET | `/loans/:id` | Loan details and repayment history |
| PATCH | `/loans/:id` | Edit `personName`, `notes`, or `expectedPayoffDate` |
| DELETE | `/loans/:id` | Reverse a mistaken loan with no repayments |
| POST | `/loans/:id/repayments` | Record a partial or full repayment |
| DELETE | `/loans/:id/repayments/:repaymentId` | Reverse a mistaken repayment |

Example `POST /loans` body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000001",
  "direction": "LENT",
  "personName": "Alex",
  "amount": "1000.00",
  "date": "2026-11-16",
  "expectedPayoffDate": "2026-12-16",
  "paymentMethodId": "00000000-0000-4000-8000-000000000002",
  "notes": "Short-term personal loan"
}
```

`LENT` means money you gave someone; `BORROWED` means money you received from someone. A repayment body contains `amount`, `date`, `paymentMethodId`, and optional `notes`. Loan and repayment bodies (and DPS payments) also accept an optional `postedAt`: the device's timestamp, with a time zone, for when the payment was recorded. It sets the time of the cash row while `date` stays the calendar date. It must fall on `date` in some time zone and can't be in the future. Amount inputs are decimal strings with up to two decimal places. Loan responses expose the original amount as `principal`, plus `repaidAmount` and `outstandingAmount`. Decimal response amounts are JSON strings; clients must format them as money and keep submitted amounts as strings. Currency comes from the book. Dates use `YYYY-MM-DD`; actual cash movements cannot be future dated. Due/overdue flags use the server's current calendar day.

Status is `OPEN`, `PARTIALLY_REPAID`, or `SETTLED`, with separate `isDueToday` and `isOverdue` flags. List responses contain `data`, `total`, and `nextOffset`. Summary amounts remain separate as `outstandingReceivables`, `outstandingPayables`, `overdueReceivables`, and `overduePayables`. List defaults are `offset=0` and `limit=20` (maximum `100`); `search` matches the person name. Send only fields accepted by the DTO; financial fields cannot be patched.

Loan transactions affect book and historical balances and appear in transaction history with loan metadata. They are excluded from normal income, spending, savings, and spending trends. Monthly overviews expose `loanCashIn` and `loanCashOut` alongside cash balances. Incoming loan cash is not automatically allocated; outgoing payments consume unallocated cash, restored to its original batches on reversal. Correct these transactions through loan endpoints.

Cash-flow forecasts include the remaining balance on the expected payoff date. Overdue and due-today amounts appear once on the next projection day. Forecasts never post payments. This version has no interest, installment schedules, opening balances for existing loans, or email reminders.

Unit tests run with `yarn test --runInBand`. PostgreSQL integration tests (loans, wallets and transfers) are opt-in: set `TEST_DATABASE_URL` (the older `LOAN_TEST_DATABASE_URL` still works) to a disposable PostgreSQL test database and run `yarn test integration --runInBand`. The tests create and drop a uniquely named schema; the database role needs schema-creation permissions. They do not use `DATABASE_URL` for connections.

## Allocation API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/allocations` | Manually allocate available money |
| `GET` | `/allocations?bookId=<bookId>` | List allocation batches for a book |
| `GET` | `/allocations/:id` | Get allocation details |

Ordinary income uses the `autoAllocate` setting (default true for escrow books
and false for operating books); incoming loan cash never invokes allocation.
The priority is emergency
repayment, recurring-expense sinking funds, and then goals. Recurring funds
receive only the amount required for the current period. Any remainder is
recorded as unallocated; an ordinary expense consumes unallocated amounts
oldest-first, preventing spent money from being allocated during reconciliation.

## Sinking-funds API

Sinking funds are planned savings for known future expenses such as vehicle maintenance, annual fees, or repairs.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/sinking-funds` | Create a sinking fund |
| `GET` | `/sinking-funds?bookId=<bookId>` | List funds with progress metrics |
| `GET` | `/sinking-funds/:id` | Get one fund and deposits |
| `PATCH` | `/sinking-funds/:id` | Update fund details |
| `POST` | `/sinking-funds/:id/deposits` | Add a deposit |
| `DELETE` | `/sinking-funds/deposits/:depositId` | Remove a deposit |
| `DELETE` | `/sinking-funds/:id` | Delete a fund |

Create body:

```json
{
  "bookId": "00000000-0000-4000-8000-000000000000",
  "name": "Car Servicing",
  "targetAmount": 15000,
  "deadline": "2026-11-30",
  "category": "Vehicle"
}
```

List responses include `progressPct`, `remaining`, `monthlyNeeded`, `monthsLeft`, and deposits. Deposits cannot push `savedAmount` above `targetAmount`.

## Cash-flow API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/cash-flow?bookId=<bookId>&days=<days>` | Project a daily cash-flow timeline |

`days` defaults to `90` and must be between `30` and `365`. Projections start from the balance represented by transactions through today, then consider future-dated transactions, outstanding loan payoff dates, recurring bills, unfunded sinking-fund deadlines, and average ordinary spending. Income defaults to the average of the three prior completed calendar months (including zero-income months); a planned income transaction replaces that estimate for its month. Books with no income history fall back to their configured monthly income. Each item contains `date`, `balance`, and `isShortfall`.

## Spending trends API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/spending-trends?bookId=<bookId>` | Compare three-month ordinary spending and income averages |

## Notifications and cron

`GET /cron/daily` is a protected scheduler endpoint. It finds recurring
payments due within seven days, avoids duplicate sends with notification logs,
and sends reminder emails through Resend using `CRON_SECRET` for authorization.

## Insights API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/insights/monthly-dashboard?bookId=<bookId>&month=<month>&year=<year>` | Combined monthly dashboard |
| `GET` | `/insights/monthly-overview?bookId=<bookId>&month=<month>&year=<year>` | Income, expenses, savings, savings rate, and carryover-aware cash availability |
| `GET` | `/insights/category-breakdown?bookId=<bookId>&month=<month>&year=<year>` | Top expense categories |
| `GET` | `/insights/yearly-trend?bookId=<bookId>&year=<year>` | Monthly income, expenses, and net |

The monthly dashboard combines overview, category breakdown, fixed-vs-variable expenses, payment-method distribution, and the top five expense transactions. `month` must be between `1` and `12`.

Transfers and wallet opening balances are not income or spending: they are left out of income, expenses, savings, categories, and the yearly trend. They do move cash, so the monthly overview counts them in its opening and closing balances and reports them as `transferCashIn`, `transferCashOut`, and `walletOpeningCashIn`. The cash-flow timeline counts them too.

Insights routes require the access-token cookie and validate book ownership.

## Swagger and API discovery

Swagger UI: `http://localhost:3000/api/docs`. It is not served when
`NODE_ENV=production`.

Use the auth cookies from login when calling protected routes. Swagger's
Bearer authorization control is metadata for the JWT scheme; the runtime
strategy reads the `access_token` cookie. Swagger includes the
modules listed in `src/main.ts`; other implemented routes may be available via
REST without appearing in the generated document until added to that list.

## Project structure

```text
src/
├── auth/                 JWT login, signup, refresh, logout
├── user/                 User profile management
├── book/                 Books and balances
├── transaction/          Transactions of every type, filtered by wallet
├── wallet/               Wallets in a book, balances, opening balances
├── transfer/             Transfers between wallets and books
├── allocation/           Automatic income allocation and reconciliation
├── category/             Category catalogs and custom categories
├── payment-method/       Payment-method catalogs and custom methods
├── recurring-expense/    Recurring bills and automatic payment posting
├── goals/                Savings goals and deposits
├── emergency-funds/      Emergency borrowing and repayment
├── sinking-funds/        Planned future-expense savings
├── loans/                Lending, borrowing, repayment history, and summaries
├── cash-flow/            Projected daily cash-flow timeline
├── insights/             Monthly and yearly analytics
├── spending-trends/      Spending comparisons and trends
├── notification/         Recurring-payment reminders
├── cron/                 Protected scheduled-job endpoint
├── cloudinary/            Profile-image storage integration
├── database/             Prisma service and database module
├── prisma/               Schema fragments and migrations
└── common/               Response envelope, filters, interceptors, and types
```

## Development commands

```bash
yarn start:dev       # Run with file watching
yarn build           # Compile the application
yarn lint            # Run ESLint and apply fixes
yarn format          # Format TypeScript files
yarn test            # Run unit tests
yarn test:watch      # Run tests in watch mode
yarn test:cov        # Generate coverage
yarn test:e2e        # Run end-to-end tests
yarn prisma studio  # Inspect the database locally
```

## Database workflow

Prisma schema files are in `src/prisma/`; migrations are in `src/prisma/migrations/`.

```bash
yarn prisma migrate deploy
yarn prisma migrate dev --name describe-your-change
yarn prisma generate
```

Do not commit secrets or a production `.env`. Use a strong `JWT_SECRET`, restrict database access, and run migrations as part of deployment.

## License

This project is currently marked `UNLICENSED` in `package.json`.
