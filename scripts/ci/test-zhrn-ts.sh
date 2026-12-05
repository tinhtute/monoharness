#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../cli"
bun install --frozen-lockfile
if [ "${1:-}" = "--release" ]; then
  exec bun scripts/release.ts --version 0.0.0-ci --smoke
fi
bun run typecheck
bun test
bun run package:check
