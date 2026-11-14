# StrideLK database and production runbook

This runbook covers database safety, releases, backups and restores for StrideLK.
StrideLK is a university demo store: **no real customer data** may be stored while it runs on
free plans (Neon Free, GitHub Free, Vercel Hobby).

## 1. Where things live

| Place | Who has access | Holds |
|---|---|---|
| `stridelk-store` (private repo) | All team members (write) | App code, migrations, development scripts, CI. **No production secrets** |
| `stridelk-prod-ops` (private repo) | Only the 1–2 production maintainers | Production workflows and **all production secrets** (see docs/ops-repo/) |
| Vercel (Hobby) | Project owner | Runtime variables. Production uses `stridelk_app` only |
| Neon DEV organization / project | Developers (Collaborator role, Viewer on DEV) | `development` (root), `preview`, shadow database `stridelk_shadow` |
| Neon PROD organization / project | Maintainers only | `production` (root branch) |

## 2. Safety model (read this first)

The scripts in `scripts/db/` **prevent accidents. They are not a security boundary.**
These all bypass them:

- `npx prisma migrate reset`, `npx prisma migrate dev`, `npx prisma db push --force-reset`, `npx prisma db execute`
- Prisma Studio, the Neon SQL Editor, `psql`, any database client

What actually protects production:

1. **Restricted credentials.** Outside `stridelk-prod-ops`, the only production credentials are
   `stridelk_app` (Vercel). It cannot drop tables, truncate, or delete anything except carts.
2. **Isolation.** Production is a separate Neon organization and project with no developer members.
   Production owner credentials exist only in `stridelk-prod-ops` secrets.
3. **Restore options.** Neon instant restore (Free: **6 hours / 1 GB of changes**, root branch only)
   and an encrypted `pg_dump` taken before every production migration.

Neon API keys are **never read-only by type** (project-scoped keys have Editor access). The scripts
only make GET requests, and we use personal keys of users who have **Viewer** permission only.

## 3. Credentials map

| Name | Local `.env` | `stridelk-store` secrets | Vercel Dev / Preview | Vercel Production | `stridelk-prod-ops` |
|---|---|---|---|---|---|
| `DATABASE_URL` / `DIRECT_URL` | dev owner (given privately) | — | dev / preview `stridelk_app` | prod `stridelk_app` (pooled / direct) | — |
| `SHADOW_DATABASE_URL` | dev owner → `stridelk_shadow` | — | — | — | — |
| `PREVIEW_OWNER_DIRECT_URL`, `NEON_DEV_API_KEY` | — | yes (DEV only) | — | — | — |
| `NEON_API_KEY` | own personal key (Viewer on DEV) | — | never | never | — |
| Production owner / readonly / app URLs | **never** | **never** | never | app role only | yes |
| `VERCEL_TOKEN` | — | **never** | — | — | yes |

## 4. Neon setup (Phase 4B summary)

1. DEV organization: developers have the **Collaborator** org role with **Viewer** permission on the
   DEV project only. One or two dev leads may have **Editor** on DEV.
2. PROD organization: only the maintainers (Admin). A separate free Neon user `stridelk-prod-bot`
   gets **Collaborator + Viewer on the PROD project**; its personal API key is the only Neon key in
   `stridelk-prod-ops`.
3. DEV project: `development` (root), `preview` (child), and a database `stridelk_shadow` on `development`.
4. PROD project: `production` root branch, same region (Singapore) and PostgreSQL major version as DEV.
5. In every branch, as `neondb_owner`, in this order: **roles → migrate → grants → deploy**.
   Run `docs/sql/roles.sql` (with generated passwords; it also sets schema access and default
   permissions), apply the migrations, run `docs/sql/grants.sql` and check its verification
   queries, and only then deploy.
6. Fill in `config/neon-branches.json` (via a reviewed PR) and the ops repo's copy (production entry).

## 5. Development commands (local only)

| Command | What it does | Can it erase dev data? |
|---|---|---|
| `npm run db:migration:create -- --name <name>` | Checks S1–S6, then writes a new migration using only the shadow database | No |
| `npm run db:migrate:apply:dev` | Checks G1–G5, then `prisma migrate deploy` + `prisma generate`. Never resets; stops on drift | No |
| `npm run db:migrate:status:dev` | Checks G1–G5, then `prisma migrate status` | No |
| `npm run db:reset:dev -- --i-understand-this-deletes-data` | Checks G1–G7, then `prisma migrate reset --force` | **Yes** |
| `npm run db:bootstrap` | Dry run. Add `-- --apply --target=development` to create missing catalogue rows and admin | No (create-only) |

There is **no `prisma migrate dev`** and **no Prisma seed hook**.

Guard checks: G1 local only · G2 URL shape · G3 `DATABASE_URL`/`DIRECT_URL` match ·
G4 approved config (production project always refused; default branch allowed) ·
G5 Neon API lookup, fails closed (protected branches refused for resets) ·
G6 at most **100 orders** · G7 type `RESET <branch-id>`.
Shadow checks: S1 local, direct URL · S2 approved DEV development branch · S3 Neon API ·
S4 database exactly `stridelk_shadow` · S5 not the app database · S6 `current_database()`.

## 6. Releasing to production

Migrations must be **backwards-compatible** (add first, remove later), so the live version keeps
working while a migration is applied.

Order: **roles → migrate → grants → deploy**. `docs/sql/roles.sql` runs once per branch before the
first migration. After any migration that adds a table, run `docs/sql/grants.sql` again before
deploying.

1. Open a PR in `stridelk-store`. A maintainer **reviews the code and every `migration.sql`**.
2. Merge to `main`. Vercel does **not** deploy `main` automatically (`vercel.json`).
3. In `stridelk-prod-ops`: run **Production DB migrate** with the full commit SHA and
   `MIGRATE <first 7 characters>` (skip if the commit has no new migrations).
   It verifies the target, lists pending migrations, records the restore time, makes an encrypted
   backup, applies the migrations, and re-checks them.
4. Run **Production deploy** with the same SHA and `DEPLOY <first 7 characters>`.
   It refuses to deploy unless the migration gate passes (Prisma exit code **and** SQL check).

Fallbacks:

- **Owner's computer:** run **Production deploy** with `check_only` ticked, then deploy the **same
  commit** locally with `npx vercel deploy --prod` (logged in as the Vercel owner).
- **Vercel dashboard Redeploy / Promote:** for rolling back to an earlier deployment only.

Vercel production builds do not need a database: CI builds with placeholder URLs to prove it.

## 7. Preview migrations

Run **DB migrate (preview)** in `stridelk-store` (type `MIGRATE PREVIEW`). It uses DEV-project
secrets only and verifies the target is the approved preview branch.

## 8. Production bootstrap (once)

Run **Production bootstrap** in `stridelk-prod-ops`: first as a dry run (`DRY RUN`), then with
`apply` ticked (`BOOTSTRAP PRODUCTION`). It uses `stridelk_app`, creates only what is missing, never
promotes an existing user, and requires a private admin address and a password of 12+ characters.

## 9. Backups and restore

### Backups

Every production migration first makes a backup: `pg_dump --format=custom --no-owner --no-acl` as
`stridelk_readonly`, piped straight into `gpg --encrypt` with the maintainers' **public** key.
The encrypted file is kept for **1 day** as an artifact in `stridelk-prod-ops`; the workflow summary
records the file's SHA-256 and the **row count of every table**. The GPG **private key** is kept
offline by both maintainers (two copies). Losing it makes every backup unreadable.

### Restore

1. **Decide.** Within 6 hours and 1 GB of changes: use Neon **instant restore** on the production
   root branch to the recorded restore time (it overwrites in place and keeps a `production_old_…`
   backup branch; connections drop briefly). Otherwise continue with the encrypted backup.
2. **Get the file.** Download the artifact on a maintainer's computer, check its SHA-256 against the
   workflow summary, and decrypt **offline**: `gpg --decrypt backup.dump.gpg > backup.dump`.
   Never upload the decrypted file anywhere. Delete it securely when done.
3. **Restore target.** Restore into a **new, empty branch or project first**, never directly over
   production. It must have the **same PostgreSQL major version** (`SHOW server_version;`).
4. **Roles.** `pg_dump` does not include roles. `neondb_owner` already exists (created by Neon).
   Run `docs/sql/roles.sql` with **new** generated passwords to create `stridelk_app` and
   `stridelk_readonly`.
5. **Extensions.** StrideLK's migrations currently create none. Compare
   `SELECT extname FROM pg_extension;` on source (if reachable) and target, and create any missing
   extension **before** restoring.
6. **Restore** as `neondb_owner`:
   `pg_restore --no-owner --role=neondb_owner --dbname="<target DIRECT URL>" backup.dump`
7. **Grants.** Run `docs/sql/grants.sql` and check every verification query result.
8. **Check the data.**
   - Row counts match the backup summary.
   - `prisma migrate status` reports the database is up to date (`_prisma_migrations` is restored).
   - `SELECT last_value FROM "Order_orderNumber_seq";` is above `SELECT max("orderNumber") FROM "Order";`.
9. **Check the app.** Point a preview deployment at the restored target (its `stridelk_app` URLs) and
   check: `/api/health?deep=1`, admin login, `/admin` order counts, one order's delivery timeline,
   the product list, checkout's delivery quote, and one signed test webhook on a test order.
10. **Switch over.** Update Vercel Production's `stridelk_app` URLs, update the approved config if the
    branch or endpoint changed, run **Production deploy**, and watch the site.
11. **Afterwards.** Rotate any credentials that might be affected and write down what happened.
    Practise this restore on DEV once a semester.

## 10. Tests before relying on the setup (Phase 4C)

### Neon Viewer-key tests (DEV only)

With a personal key of a user who has only Viewer on DEV: *get endpoint* and *get branch* succeed;
requesting a connection URI is refused; creating a branch is refused (if it succeeds, delete the
branch and stop to rethink).

### Vercel author tests

| # | Test | Result |
|---|---|---|
| V1 | A teammate pushes a commit to a test branch: does a preview deploy run? | _record_ |
| V2 | The owner squash-merges a teammate's PR into a test branch: does it deploy? | _record_ |
| V3 | Ops workflow deploys a teammate-authored commit as a **preview** (no `--prod`) | _record_ |
| V4 | If V3 is blocked: owner runs `vercel deploy` locally for the same commit | _record_ |

### Migration gate tests (Prisma 6.19.3, `stridelk_readonly` on DEV, temporary child branch)

| # | Case | 4a exit code | 4b | Decision |
|---|---|---|---|---|
| T1 | Up to date | _record_ | pass | pass |
| T2 | One local migration not applied | _record_ | F2 | fail |
| T3 | Failed migration | _record_ | F1 | fail |
| T4 | Database has a migration the commit lacks | _record_ | F4 | fail |
| T5 | Wrong password / unreachable host | _record_ | F6 | fail |
| T6 | Role without SELECT on `_prisma_migrations` | _record_ | F6 | fail |
| T7 | Checksum behaviour (below) | _record_ | F5 | fail |

T7 (record each result):

- T7a: stored checksum vs `sha256(raw bytes)` of an LF migration.
- T7b: a CRLF migration: does the stored checksum match raw CRLF bytes, or bytes with CRLF→LF?
- T7c: a migration starting with a UTF-8 BOM: is the BOM part of the hash?
- T7d: edit a comment in an applied migration: 4a exit code, and F5 must fire.
- T7e: change only the line endings of an applied migration: does Prisma (and F5) treat it as modified?

Then set `MIGRATION_CHECKSUM_RULE` in the ops workflows to `raw` or `lf` and record the result here.
Production migrations and deploys always use clean Linux checkouts (LF under `.gitattributes`),
so production checksums are computed from identical bytes either way.

### Production refusal tests

- `npm run db:reset:dev` with production `stridelk_app` URLs refuses at G4/G5.
- A direct `npx prisma migrate reset` with those credentials fails on permissions.
- **Production deploy** with a pending migration refuses before calling Vercel.

## 11. Rotation

Rotate Neon API keys, database passwords, the Vercel token and the deploy key every semester, and
immediately when someone leaves or a secret may have been exposed. Neon API keys never expire on
their own.

## 12. Free plan limits (accepted for the demo)

- Neon Free: 6-hour / 1 GB restore window, 10 branches per project, 1 GB per project, no protected
  branches, no scheduled backups, cold starts.
- GitHub Free: no environments, required reviewers or branch protection for private repos;
  2,000 Actions minutes and 500 MB artifact storage per month, shared by both repositories.
- Vercel Hobby: non-commercial use, one function region, no team members.
