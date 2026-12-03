#!/usr/bin/env bash
# Stands in for Stryker in scripts/ci/test-mutation-gate.sh (MUTATION_GATE_STRYKER).
# Records its arguments, working directory and sandbox variables in $STUB_LOG, copies the
# cli/src/a.ts it sees to stub.a.ts beside $STUB_LOG, copies $STUB_REPORT
# (when set) to $MUTATION_GATE_REPORT, then exits with $STUB_EXIT (default 0).
set -euo pipefail
{
	printf 'args=%s\n' "$*"
	printf 'cwd=%s\n' "$PWD"
	printf 'HOME=%s\n' "$HOME"
	printf 'XDG_CONFIG_HOME=%s\n' "$XDG_CONFIG_HOME"
	printf 'TMPDIR=%s\n' "$TMPDIR"
	printf 'MUTATION_GATE_REPORT=%s\n' "$MUTATION_GATE_REPORT"
	printf 'MUTATION_GATE_TEMP_DIR=%s\n' "$MUTATION_GATE_TEMP_DIR"
} >"$STUB_LOG"
if [ -f cli/src/a.ts ]; then cp cli/src/a.ts "$(dirname "$STUB_LOG")/stub.a.ts"; fi
if [ -n "${STUB_REPORT:-}" ]; then cp "$STUB_REPORT" "$MUTATION_GATE_REPORT"; fi
exit "${STUB_EXIT:-0}"
