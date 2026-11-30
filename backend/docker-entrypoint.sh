#!/bin/sh
# Apply the schema, optionally seed demo data on first boot, then start.
# SEED_ON_BOOT=true is for the demo / first run only — seeding TRUNCATEs
# the demo tables, so never enable it on a database with real data.
set -e
node src/migrate.js
if [ "$SEED_ON_BOOT" = "true" ]; then
  node src/seed.js
fi
exec node src/index.js
