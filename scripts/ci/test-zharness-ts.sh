#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../cli-ts"
bun install --frozen-lockfile
bun run typecheck
bun test
bun run package:check
