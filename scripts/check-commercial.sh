#!/usr/bin/env bash
# From Scalar root, use Node 24 and a Python environment with Marketer dependencies and jsonschema.
# Supply paths to TellMe admetosObjects.ts, the Admetos root and the Marketer root.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
node scripts/response-fixture.mjs "$1" > "$tmp/response.json"
diff -u tests/fixtures/response.json "$tmp/response.json"
SCALAR_CONTRACT_EXPORT="$tmp/events.json" pnpm exec vitest run tests/commercial-contract.test.ts
PYTHONPATH="$3/src:${PYTHONPATH:-}" python scripts/check-commercial.py "$2/platform/schemas/event.schema.json" "$tmp/events.json"
