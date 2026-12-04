#!/bin/sh
# Apply the schema, optionally seed demo data on first boot, then start.
# SEED_ON_BOOT=true is for the demo / first run only — seeding TRUNCATEs
# the demo tables, so never enable it on a database with real data.
set -e
node src/migrate.js
if [ "$SEED_ON_BOOT" = "true" ]; then
  # M-8: seeding TRUNCATEs the demo tables — refuse outright in
  # production, where a stray SEED_ON_BOOT=true would wipe real data.
  if [ "$NODE_ENV" = "production" ]; then
    echo "[entrypoint] SEED_ON_BOOT is set in production — refusing to seed (seeding TRUNCATEs the tables)" >&2
    exit 1
  fi
  node src/seed.js
fi
exec node src/index.js
