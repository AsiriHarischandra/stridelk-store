# stridelk-prod-ops: templates

These files are **templates** for a separate private repository, `stridelk-prod-ops`, that only the
1–2 production maintainers can access. It holds every production secret and runs production
migrations, backups, bootstrap and deploys.

Why a separate repository: on GitHub Free, every collaborator of a private personal-account
repository has write access, can run workflows and can read repository secrets. So
`stridelk-store` must never hold production secrets.

The ops repository uses its **own reviewed copies** of these files. It never downloads or runs
them from `stridelk-store` at run time.

## Layout of stridelk-prod-ops

```
stridelk-prod-ops/
  .github/workflows/migrate.yml      <- workflows/migrate.yml
  .github/workflows/deploy.yml       <- workflows/deploy.yml
  .github/workflows/bootstrap.yml    <- workflows/bootstrap.yml
  scripts/                           <- scripts/*
  bootstrap/                         <- reviewed copies of stridelk-store scripts/db/{bootstrap,guard,neon-api,catalog-data}.ts
  config/neon-branches.json          <- the PRODUCTION project entry only (real IDs, no placeholders)
  package.json, package-lock.json    <- package.json here; run `npm install` once to create the lock file
```

## One-time setup (maintainer)

1. Create the private repository `stridelk-prod-ops` under the maintainer's personal account.
   **Do not add collaborators** other than the second maintainer.
2. Copy the files as shown above and commit the generated `package-lock.json`.
3. Fill in the constants in the three workflows:
   - `PG_CLIENT_MAJOR`: the production PostgreSQL major version (`SHOW server_version;`).
   - `PGDG_KEY_FINGERPRINT`: check it against postgresql.org before first use.
   - `MIGRATION_CHECKSUM_RULE`: `raw` or `lf`, **only after test T7** (docs/db-runbook.md).
     Until then the migration gate refuses to run.
4. In `stridelk-store` → Settings → Deploy keys: add the **public** half of a new SSH key,
   **read-only** (do not tick "Allow write access"). Store the private half as `APP_REPO_DEPLOY_KEY`.
5. Settings → Actions → General: set artifact and log retention to the minimum (1 day).
6. Add the repository secrets below.

## Repository secrets (stridelk-prod-ops only)

| Secret | Contents |
|---|---|
| `PROD_OWNER_DIRECT_URL` | Production `neondb_owner`, **direct** (no `-pooler`). Migrations only |
| `PROD_APP_DIRECT_URL` | Production `stridelk_app`, direct. Bootstrap |
| `PROD_READONLY_DIRECT_URL` | Production `stridelk_readonly`, direct. Backups and the migration gate |
| `NEON_PROD_BOT_API_KEY` | Personal API key of the `stridelk-prod-bot` Neon user (Viewer on the PROD project only) |
| `PROD_ADMIN_EMAIL`, `PROD_ADMIN_PASSWORD` | Production admin account (private address, 12+ characters) |
| `BACKUP_GPG_PUBLIC_KEY` | Armored **public** key only. The private key stays offline with the maintainers |
| `APP_REPO_DEPLOY_KEY` | Private half of the read-only deploy key for `stridelk-store` |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Vercel CLI deploys (give the token an expiry date) |

Never store any of these in `stridelk-store`, Vercel, or a local `.env`.
