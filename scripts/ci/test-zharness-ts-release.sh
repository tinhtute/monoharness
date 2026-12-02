#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../cli-ts"
bun install --frozen-lockfile
bun scripts/release.ts --version 0.0.0-ci --smoke
