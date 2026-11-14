#!/usr/bin/env bash
# Installs the PostgreSQL client (psql, pg_dump) of exactly PG_CLIENT_MAJOR in THIS job.
# Never relies on tools installed by other jobs or preinstalled on the runner.
set -euo pipefail

: "${PG_CLIENT_MAJOR:?PG_CLIENT_MAJOR must be set to the production PostgreSQL major version}"
: "${PGDG_KEY_FINGERPRINT:?PGDG_KEY_FINGERPRINT must be set (see docs/db-runbook.md)}"

key_file="$(mktemp)"
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$key_file"
actual_fpr="$(gpg --show-keys --with-colons "$key_file" | awk -F: '$1=="fpr"{print $10; exit}')"
if [ "$actual_fpr" != "$PGDG_KEY_FINGERPRINT" ]; then
  echo "::error::PostgreSQL apt signing key fingerprint does not match PGDG_KEY_FINGERPRINT."
  exit 1
fi

sudo install -d -m 0755 /usr/share/postgresql-common/pgdg
sudo install -m 0644 "$key_file" /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
. /etc/os-release
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends "postgresql-client-${PG_CLIENT_MAJOR}"

pg_bin="/usr/lib/postgresql/${PG_CLIENT_MAJOR}/bin"
psql_major="$("$pg_bin/psql" --version | sed -E 's/^psql \(PostgreSQL\) ([0-9]+).*/\1/')"
if [ "$psql_major" != "$PG_CLIENT_MAJOR" ]; then
  echo "::error::Installed psql major version ($psql_major) is not $PG_CLIENT_MAJOR."
  exit 1
fi
"$pg_bin/pg_dump" --version
echo "PG_BIN=$pg_bin" >> "$GITHUB_ENV"
