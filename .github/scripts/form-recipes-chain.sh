#!/usr/bin/env bash
# form-recipes-chain.sh — run api v1's form recipes chain spec (#3216)
# against a real api_v2.
#
# Used by ci.yml's Test job, and by hand. It builds api_v2, starts the built
# server on a scratch database, imports this checkout's recipe files with the
# built import-forms, runs
# apps/api/src/forms/form-definitions/form-recipes-chain.spec.ts against that
# server, then stops the server and drops the database.
#
# The set mixes v1 and v2 (#96): #5's worked example, a v2 definition, takes
# the place of its v1 twin, in a copy of the recipes folder.
#
# Needs a Postgres it may create a database in. Optional environment:
#   DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD — default localhost, 5432,
#                 postgres, postgres (ci.yml's Postgres service).
#   REPORT_JSON — where to write Vitest's JSON report. ci.yml reads it to
#                 fail when the spec was skipped.

set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
API_V2="$ROOT/apps/api_v2"

export DB_HOST=${DB_HOST:-localhost}
export DB_PORT=${DB_PORT:-5432}
export DB_USERNAME=${DB_USERNAME:-postgres}
export DB_PASSWORD=${DB_PASSWORD:-postgres}
export DB_NAME="form_recipes_chain_$$"

# Not secrets: they open only the scratch database's server, on loopback.
FORM_RECIPES_SECRET=form-recipes-chain-key
SERVER_LOG=$(mktemp)
RECIPES=$(mktemp -d)
SERVER_PID=""

# Runs SQL against the server's maintenance database, with api_v2's pg.
admin_sql() {
  (cd "$API_V2" && SQL="$1" node -e '
    const { Client } = require("pg");
    const client = new Client({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: "postgres",
    });
    client
      .connect()
      .then(() => client.query(process.env.SQL))
      .then(() => client.end())
      .catch((error) => {
        console.error(error.message);
        process.exit(1);
      });
  ')
}

cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  admin_sql "drop database if exists $DB_NAME with (force)" || true
  rm -f "$SERVER_LOG"
  rm -rf "$RECIPES"
}
trap cleanup EXIT

cd "$ROOT"
pnpm exec nx run api_v2:build

cp apps/api/src/forms/form-definitions/recipes/*.json "$RECIPES"
cp packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json "$RECIPES"

admin_sql "create database $DB_NAME"

PORT=$(node -e '
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => {
    console.log(server.address().port);
    server.close();
  });
')
API_V2_URL="http://127.0.0.1:$PORT"

# The settings api_v2's e2e harness boots the built server with
# (apps/api_v2/e2e/support.ts), plus the form recipes key.
api_v2() {
  env \
    NODE_ENV=test \
    PORT="$PORT" \
    BETTER_AUTH_URL="$API_V2_URL" \
    EDITOR_ORIGIN=http://localhost:3000 \
    BETTER_AUTH_SECRET=api-v2-test-secret-at-least-thirty-two-characters \
    GOOGLE_CLIENT_ID=api-v2-test-client \
    GOOGLE_CLIENT_SECRET=api-v2-test-client-secret \
    GOOGLE_ALLOWED_DOMAINS=govtech.bb \
    API_V2_ADMIN_EMAILS=admin@govtech.bb \
    FORM_RECIPES_SECRET="$FORM_RECIPES_SECRET" \
    node "$API_V2/dist/src/$@"
}

api_v2 main.js > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!

# The server migrates the scratch database before it listens.
for attempt in $(seq 1 120); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "api_v2 exited before serving:" >&2
    cat "$SERVER_LOG" >&2
    exit 1
  fi
  if curl -fs -o /dev/null "$API_V2_URL/health"; then
    break
  fi
  if [ "$attempt" -eq 120 ]; then
    echo "api_v2 did not answer $API_V2_URL/health in 60s:" >&2
    cat "$SERVER_LOG" >&2
    exit 1
  fi
  sleep 0.5
done

api_v2 import-forms.js --folder "$RECIPES"

# One read before the spec. It proves the route and the key, and it warms
# the server: api v1's first read has 5 s, and its next read is 60 s later.
curl -fsS -o /dev/null -w "warm-up read: %{http_code} in %{time_total}s\n" \
  -H "x-form-recipes-token: $FORM_RECIPES_SECRET" "$API_V2_URL/form-recipes"

cd "$ROOT/apps/api"
REPORTERS=()
if [ -n "${REPORT_JSON:-}" ]; then
  REPORTERS=(--reporter=default --reporter=json "--outputFile.json=$REPORT_JSON")
fi
# Coverage off: api v1's thresholds are for its whole suite, not one spec.
FORM_RECIPES_CHAIN_URL="$API_V2_URL" \
  FORM_RECIPES_CHAIN_SECRET="$FORM_RECIPES_SECRET" \
  FORM_RECIPES_CHAIN_FOLDER="$RECIPES" \
  FORM_RECIPES_CHAIN_DATABASE_URL="postgres://$DB_USERNAME:$DB_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME" \
  pnpm exec vitest run --coverage.enabled=false \
  src/forms/form-definitions/form-recipes-chain.spec.ts \
  ${REPORTERS[@]+"${REPORTERS[@]}"}
