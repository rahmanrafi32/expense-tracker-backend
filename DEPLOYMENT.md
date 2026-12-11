# Deploying to the SIT VM

The API runs directly on the SIT VM (Ubuntu, x86_64) under systemd, behind
Nginx. **GitHub Actions checks, builds and packages the app; the VM only
receives the finished release and switches to it.** Nothing is compiled on the
VM, and it needs no git checkout.

```
push
  │
  ▼
GitHub Actions (every branch)
  lint · format check · type-check · migrations on an empty PostgreSQL
  · schema/migration drift check · unit + integration tests · build
  │
  │  SIT branch, or "Run workflow" on any branch
  ▼
  package: dist + production node_modules + Prisma schema/migrations + scripts → release.tgz
  │
  ▼
SIT VM ── unpack into releases/<time>-<commit>/ → check bcrypt loads → prisma migrate deploy
        → point `current` at it → restart expense-api → wait for /health/ready
        → if unhealthy, switch back to the previous release automatically
```

On the VM:

```
~/expense-api/
├── .env                              config shared by every release
├── releases/
│   ├── 20261211-101500-3f2a9c1/      one folder per deploy (dist, node_modules, src/prisma, scripts, RELEASE)
│   └── 20261212-094210-8b7e0d4/
├── current -> releases/20261212-094210-8b7e0d4    what the service runs
└── expense-api.service.before-ci     the service unit from before CI deploys (kept once)
```

Why this way:

- **Only checked code reaches SIT.** A branch that fails lint, type-checking,
  tests or the migration checks is never deployed.
- **The VM doesn't build.** No `yarn install` or `nest build` on the server, so
  a deploy doesn't compete with the running app and PostgreSQL for RAM.
- **A bad deploy can't leave SIT broken.** Migrations run before the switch: if
  they fail, the live release keeps running. If the new release doesn't answer
  `/health/ready` within 60 seconds, the previous one is put back.
- **Rollback is one command.** The newest 5 releases are kept.
- **Nightly, checked backups.** `scripts/backup.sh` keeps 14 days of database
  dumps and only deletes old ones after a new one is verified.

| File | Purpose |
| ---- | ------- |
| `.github/workflows/deploy-sit.yml` | Check every branch; package and deploy the SIT branch |
| `scripts/release.sh` | Runs on the VM: `activate` (used by CI), `rollback`, `list` |
| `scripts/expense-api.service` | systemd unit template; each deploy installs it if it changed |
| `scripts/backup.sh` | Nightly database dump, run by cron on the VM |
| `src/health/health.controller.ts` | `/health` (process is up) and `/health/ready` (database answers) |

## Which branch is deployed

- **The SIT branch deploys on every push.** It's the repository variable
  `SIT_BRANCH` (**Settings → Secrets and variables → Actions → Variables**),
  and `feat/wallets-transfers` when that's not set. To point SIT at another
  branch, change the variable: no code change is needed. The branch must
  contain `.github/workflows/deploy-sit.yml`.
- **Any branch can be deployed by hand:** **Actions → CI and SIT deploy → Run
  workflow** and pick the branch. It stays on SIT until the next push to the
  SIT branch replaces it.
- **Every other push is checked but not deployed.**

`release.sh list` shows which branch each release came from.

---

## One-time setup

These steps move SIT from `scripts/deploy-sit.sh` (git pull and build on the
VM) to CI deploys. The running app is left alone until the first CI deploy
succeeds.

### 1. Node.js on the VM

CI tests and builds with Node 26 on x86_64 Ubuntu, the version the SIT VM
runs. Node must be on the `PATH` of a **non-interactive** SSH session, which is
how CI runs commands. Node from nvm usually isn't (`.bashrc` returns early for
non-interactive shells); NodeSource's package is:

```bash
ssh <sit-vm> 'command -v node; node -v; uname -m'
# want: /usr/bin/node, v26.x, x86_64
```

If the VM's Node major version changes, change `node-version` in
`.github/workflows/deploy-sit.yml` to match (each deploy warns when they
differ). To install Node from NodeSource:

```bash
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt -y install nodejs
```

PostgreSQL, Nginx and the TLS certificate stay as they are.

### 2. App folder

```bash
mkdir -p ~/expense-api/releases
```

### 3. Production `.env`

Copy the `.env` the current checkout uses:

```bash
cp <path-of-the-current-checkout>/.env ~/expense-api/.env
chmod 600 ~/expense-api/.env
```

Every release links its `.env` to this file, so config is edited in one place.
After changing it, run `sudo systemctl restart expense-api`.

Things the deploy reads from it:
- `DATABASE_URL`: used by the app and by `prisma migrate deploy`.
- `PORT`: the health check calls `http://127.0.0.1:$PORT/health/ready` (3000
  when unset). Keep it the port Nginx proxies to.

### 4. Give GitHub Actions SSH access

CI uses its own key, never your personal one. On your Mac:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/expense_ci -N "" -C "github-actions-expense-sit"
ssh <sit-vm> 'cat >> ~/.ssh/authorized_keys' < ~/.ssh/expense_ci.pub
ssh-keyscan -t ed25519 <VM_IP>        # the VM's host key, so CI can verify it
```

In GitHub: **Settings → Environments → New environment** named `sit`, with
these **environment secrets**:

| Secret | Value |
| ------ | ----- |
| `VM_HOST` | The VM's public IP or hostname |
| `VM_USER` | The VM user that should own and run the app |
| `VM_SSH_KEY` | Contents of `~/.ssh/expense_ci` (the private key, with the BEGIN/END lines) |
| `VM_KNOWN_HOSTS` | The line `ssh-keyscan` printed |

CI restarts the service, installs the unit and reads its logs with `sudo`,
without a terminal, so `VM_USER` needs passwordless sudo. The admin user Azure
creates has it; check with `ssh <sit-vm> 'sudo -n true && echo ok'`.

### 5. First deploy

Run **Actions → CI and SIT deploy → Run workflow** on the SIT branch (or push
to it).

The first deploy replaces `/etc/systemd/system/expense-api.service`, which ran
the app from the git checkout, with one that runs `~/expense-api/current`. The
old unit is saved as `~/expense-api/expense-api.service.before-ci`. If the
first release fails its health check, that old unit is put back and the
checkout's app restarted, so SIT stays up.

Check it:

```bash
ssh <sit-vm>
~/expense-api/current/scripts/release.sh list
systemctl status expense-api               # WorkingDirectory=…/expense-api/current
curl -s http://127.0.0.1:3000/health/ready
```

Then open the public `https://…/health/ready` through Nginx.

Once SIT has run from CI deploys for a while, the old git checkout can be
deleted. It isn't used anymore.

### 6. Daily cron

`vercel.json` schedules `GET /cron/daily` at 04:00 UTC, but that only runs on
Vercel. On the VM, add it to the user's crontab (`crontab -e`), unless a
crontab entry for it already exists (then point it at the new path):

```cron
0 4 * * * curl -fsS -H "Authorization: Bearer $(grep '^CRON_SECRET=' $HOME/expense-api/.env | cut -d= -f2-)" http://127.0.0.1:3000/cron/daily >> $HOME/expense-api/cron.log 2>&1
```

Cron uses the VM's time zone; Azure VMs default to UTC. The secret is read
from `.env`, so it's never written into the crontab.

---

## Deploying

Push to the SIT branch. The run:

1. **check** (every branch): `yarn install --frozen-lockfile`, `eslint`
   (without `--fix`), `prettier --check`, `tsc --noEmit`, `prisma migrate
   deploy` on an empty PostgreSQL 16, a drift check that fails when
   `src/prisma` has changes no migration creates, `yarn test --runInBand` with
   `TEST_DATABASE_URL` set (so the `*.integration.spec.ts` suites run), and
   `yarn build`.
2. **package** (SIT branch / Run workflow only): copies `dist`, `package.json`,
   `yarn.lock`, `prisma.config.ts`, `src/prisma` and `scripts`, runs `yarn
   install --production` (which also generates the Prisma client), and writes
   `RELEASE` (commit, branch, build time, Node version).
3. **deploy**: uploads `release.tgz`, unpacks it into `~/expense-api/releases/<name>`
   and runs `scripts/release.sh activate <name>`, which:
   - links `~/expense-api/.env` into the release
   - checks that `bcrypt` loads (the release was built for this CPU and OS)
   - runs `prisma migrate deploy`; **if it fails, it stops here and the live
     release keeps running**
   - installs the systemd unit if `scripts/expense-api.service` changed
   - points `current` at the release, restarts `expense-api` and waits up to
     60 seconds for `/health/ready`
   - if the app isn't healthy, **switches back to the previous release**,
     deletes the failed one, and the workflow fails. The app's logs aren't
     printed into the job log, which is public for a public repository: read
     them on the VM with `journalctl -u expense-api -n 100`
   - keeps the newest 5 releases

Deploys run one at a time, whichever branch they come from. `prisma` and
`dotenv` are production dependencies because the VM runs migrations and
`prisma.config.ts` from the release.

## Rolling back

```bash
ssh <sit-vm>
~/expense-api/current/scripts/release.sh list        # * marks the live release
~/expense-api/current/scripts/release.sh rollback    # the release before the live one
~/expense-api/current/scripts/release.sh rollback 20261211-101500-3f2a9c1
```

A rollback switches code only. **Prisma has no down migrations, so the
database stays migrated.** Write each migration so the release before it still
works: add a column or table in one release, and only drop or rename the old
one in a later release.

The next push to the SIT branch deploys normally again.

---

## Backups

`scripts/backup.sh` dumps the database every night. A failure can never cost
you good backups:
- It reads `DATABASE_URL` from `~/expense-api/.env`, so no password goes into
  the crontab. URL options only Prisma understands (`schema`,
  `connection_limit`, …) are dropped, because `pg_dump` rejects them.
- It writes a compressed dump, checks that `pg_restore` can read it and that it
  contains tables, and only then keeps it.
- It deletes dumps older than 14 days **only after** that night's dump was
  checked. If backups start failing, the old ones stay.
- It logs every run and exits with an error on failure.

### Set it up once

`pg_dump` must be installed on the VM, at the same major version as the
database server or newer:

```bash
pg_dump --version
psql "$(grep -m1 '^DATABASE_URL=' ~/expense-api/.env | cut -d= -f2- | tr -d "\"'")" -tAc 'SHOW server_version'
```

PostgreSQL installed on the VM with apt already includes it. Otherwise install
the client for the server's version, for example
`sudo apt -y install postgresql-client-16` (on Ubuntu releases that don't ship
16, add the PostgreSQL apt repository first: https://www.postgresql.org/download/linux/ubuntu/).

Then:

```bash
mkdir -p ~/backups
crontab -e
```

Add:

```cron
0 2 * * * $HOME/expense-api/current/scripts/backup.sh >> $HOME/backups/backup.log 2>&1
```

Run it once by hand to check it works:

```bash
~/expense-api/current/scripts/backup.sh
ls -lh ~/backups
```

Now and then, check that the nightly runs succeed: `tail ~/backups/backup.log`
should end in `OK`, and a `FAILED` line says why.

Backups on the VM are lost with the VM. Turn on **Azure Backup** for the VM
(VM → Backup in the portal), or copy `~/backups` somewhere else regularly.

### Test a restore (once now, then every few months)

A backup you've never restored isn't proven to work. This restores the newest
dump into a **separate scratch database**, so SIT's data isn't touched. If
`DATABASE_URL` has Prisma-only options such as `?schema=public`, remove them
from `URL` first.

```bash
URL="$(grep -m1 '^DATABASE_URL=' ~/expense-api/.env | cut -d= -f2- | tr -d "\"'")"
BASE="${URL%%\?*}"; QUERY="${URL#"$BASE"}"
DB="${BASE##*/}"                                      # the database name
TEST_URL="${BASE%/*}/${DB}_restore_test$QUERY"
DUMP="$(ls -t ~/backups/${DB}_*.dump | head -1)"

psql "$URL" -c "CREATE DATABASE ${DB}_restore_test"   # or: sudo -u postgres createdb --owner=<db user> ${DB}_restore_test
pg_restore --no-owner --single-transaction --dbname="$TEST_URL" "$DUMP"
psql "$TEST_URL" -c 'SELECT (SELECT count(*) FROM "User") AS users, (SELECT count(*) FROM "Transaction") AS transactions, (SELECT count(*) FROM _prisma_migrations) AS migrations;'
psql "$URL" -c "DROP DATABASE ${DB}_restore_test"
```

The counts should match SIT up to the time of the backup.

### Restore SIT from a backup

This **replaces all current data** with the backup. The database is emptied
first, because restoring over existing tables fails with "already exists".

```bash
URL="$(grep -m1 '^DATABASE_URL=' ~/expense-api/.env | cut -d= -f2- | tr -d "\"'")"
DUMP=~/backups/<db>_YYYY-MM-DD_HHMMSS.dump            # the backup to restore

sudo systemctl stop expense-api                       # nothing writes during the restore
psql "$URL" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
pg_restore --no-owner --single-transaction --dbname="$URL" "$DUMP"
sudo systemctl start expense-api
curl -s http://127.0.0.1:3000/health/ready
```

Emptying the schema needs the database's owner; if `DATABASE_URL`'s user
isn't, run that line as `sudo -u postgres psql -d <db> -c '…'`.
`--single-transaction` makes the restore all or nothing: if it fails, fix the
cause and run it again. `_prisma_migrations` is part of the dump; if the backup
is older than the live release, the next deploy applies the missing
migrations.

---

## Everyday commands (on the VM)

| Task | Command |
| ---- | ------- |
| List releases | `~/expense-api/current/scripts/release.sh list` |
| Roll back | `~/expense-api/current/scripts/release.sh rollback` |
| What's live | `cat ~/expense-api/current/RELEASE` |
| Status | `systemctl status expense-api` |
| Live logs | `journalctl -u expense-api -f` |
| Logs from the last hour | `journalctl -u expense-api --since "1 hour ago"` |
| Restart | `sudo systemctl restart expense-api` |
| Migration status | `cd ~/expense-api/current && node node_modules/prisma/build/index.js migrate status` |
| Run a backup now | `~/expense-api/current/scripts/backup.sh` |
| Backup log | `tail ~/backups/backup.log` |

## Troubleshooting

| Symptom | Likely cause |
| ------- | ------------ |
| "Check the migrations match the schema" fails | A change in `src/prisma` has no migration. Run `yarn prisma migrate dev --name <description>` and commit the migration |
| Deploy fails with `Permission denied (publickey)` | `VM_SSH_KEY` is wrong, or `expense_ci.pub` isn't in the VM user's `~/.ssh/authorized_keys` |
| Deploy fails with `Host key verification failed` | `VM_KNOWN_HOSTS` is missing or old: run `ssh-keyscan -t ed25519 <VM_IP>` again |
| Deploy fails with `sudo: a terminal is required` | `VM_USER` has no passwordless sudo (step 4) |
| `node is not on the PATH of a non-interactive SSH session` | Node comes from nvm or similar. Install it from NodeSource (step 1) |
| `Missing …/expense-api/.env` | Step 3 isn't done |
| `bcrypt does not load on this VM` | The release was built for another CPU or OS. The workflow builds on `ubuntu-24.04` (x86_64); `uname -m` on the VM must say `x86_64` |
| `Migrations failed; the live release is unchanged` | Nothing was switched. Prisma marks the migration as failed and refuses further deploys (`P3009`) until it's resolved: fix the database by hand, then on the VM run `cd ~/expense-api/current && node node_modules/prisma/build/index.js migrate resolve --rolled-back <migration>`, fix the migration and push again |
| `… failed its health check` | The previous release was restored. Find the cause on the VM: `journalctl -u expense-api -n 100` |
| `/health/ready` returns 503 | PostgreSQL is down or `DATABASE_URL` is wrong |
| `502 Bad Gateway` from Nginx | The app isn't running: `systemctl status expense-api`, `journalctl -u expense-api -n 100` |
| "start request repeated too quickly" | The app crashed 5 times in 60 seconds. Fix the cause from `journalctl`, then `sudo systemctl reset-failed expense-api && sudo systemctl restart expense-api` |
| `backup.log` shows `FAILED` | The line says why: usually the database is unreachable, `DATABASE_URL` is wrong, or `pg_dump` is older than the server (`server version mismatch`). Old backups were kept. Fix it and run the script by hand |
| Need the pre-CI service back | `sudo cp ~/expense-api/expense-api.service.before-ci /etc/systemd/system/expense-api.service && sudo systemctl daemon-reload && sudo systemctl restart expense-api` |
