#!/usr/bin/env bash
# Fixture tests for scripts/ci/mutation-gate.sh (plan R10): killed -> pass, survived -> fail,
# no coverage -> fail, runner crash -> fail, plus diff scoping and the HOME/XDG_CONFIG_HOME/TMPDIR
# sandbox. Stryker is replaced by scripts/ci/fixtures/mutation-gate/stub-stryker.sh through
# MUTATION_GATE_STRYKER, so no mutant runs and the cli/mutation workspace need not be installed.
# Run: bash scripts/ci/test-mutation-gate.sh   (needs bash, git and bun; no network)
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
gate="$here/scripts/ci/mutation-gate.sh"
fx="$here/scripts/ci/fixtures/mutation-gate"

tmp=$(mktemp -d)
cleanup() { if command -v trash >/dev/null 2>&1; then trash "$tmp" 2>/dev/null || true; else rm -rf "${tmp:?}"; fi; }
trap cleanup EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok  - $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL - $1"; }

out=""
rc=0
expect() { # <name> <want-rc>
	if [ "$rc" -eq "$2" ]; then ok "$1 (rc=$rc)"; else bad "$1: want rc=$2, got rc=$rc: $out"; fi
}
has() { # <name> <substring of the gate output>
	case "$out" in *"$2"*) ok "$1" ;; *) bad "$1: no '$2' in: $out" ;; esac
}
logged() { # <name> <exact line of the stub log>
	if grep -qxF -- "$2" "$tmp/stub.log" 2>/dev/null; then ok "$1"; else bad "$1: no line '$2' in stub log: $(cat "$tmp/stub.log" 2>/dev/null)"; fi
}

# A throwaway repository: base commit, then a head commit that changes cli/src lines.
repo="$tmp/repo"
g() { git -C "$repo" -c user.name=fixture -c user.email=fixture@example.invalid -c core.hooksPath=/dev/null -c commit.gpgsign=false "$@"; }
mkdir -p "$repo/cli/src/sub" "$repo/docs"
git init -q "$repo"
printf 'export const a = 1\nexport const b = 2\nexport const c = 3\n' >"$repo/cli/src/a.ts"
printf 'line1\nline2\nline3\nline4\nline5\nline6\n' >"$repo/cli/src/sub/b.ts"
printf 'keep\ndrop\n' >"$repo/cli/src/c.ts"
printf 'declare const x: number\n' >"$repo/cli/src/types.d.ts"
printf 'doc\n' >"$repo/docs/readme.md"
g add -A && g commit -q -m base
g tag base
printf 'export const a = 1\nexport const b = 20\nexport const c = 30\nexport const d = 4\n' >"$repo/cli/src/a.ts"
printf 'line1\nline2\nline3\nline4\nLINE5\nline6\n' >"$repo/cli/src/sub/b.ts"
printf 'keep\n' >"$repo/cli/src/c.ts"
printf 'declare const x: string\n' >"$repo/cli/src/types.d.ts"
printf 'doc changed\n' >"$repo/docs/readme.md"
g add -A && g commit -q -m head
g tag head
g checkout -q base
printf 'doc only\n' >"$repo/docs/readme.md"
g commit -q -am docs-only
g tag docs-only
# One branch per awkward path, each off base: a space, a non-ASCII name (core.quotePath would
# quote it), and names Stryker's --mutate list cannot carry (a comma, a glob bracket).
path_case() { # <tag> <path under cli/src>
	g checkout -q base
	printf 'export const p = 1\nexport const q = 2\n' >"$repo/cli/src/$2"
	g add -A && g commit -q -m "$1"
	g tag "$1"
}
path_case spaced 'with space.ts'
path_case unicode 'thử.ts'
path_case comma 'a,b.ts'
path_case bracket 'x[1].ts'
g checkout -q head

# <report fixture or empty> <stub exit> [base] [head]
gate_run() {
	rc=0
	: >"$tmp/stub.log"
	out=$(cd "$repo" && MUTATION_GATE_STRYKER="$fx/stub-stryker.sh" STUB_LOG="$tmp/stub.log" \
		STUB_REPORT="$1" STUB_EXIT="$2" bash "$gate" "${3:-base}" "${4:-head}" 2>&1) || rc=$?
}

echo "verdicts"
gate_run "$fx/killed.json" 0
expect "killed -> pass" 0
has "killed: score shown" "diff mutation score 100.00% (3 of 3 detected)"
gate_run "$fx/survived.json" 0
expect "survived -> fail" 1
has "survived: score below 60%" "diff mutation score 50.00% (1 of 2 detected) is below 60%"
has "survived: mutant listed" "Survived: cli/src/a.ts:3:3 ConditionalExpression"
gate_run "$fx/no-coverage.json" 0
expect "no coverage -> fail (counts as survived)" 1
has "no coverage: scored as undetected" "diff mutation score 50.00% (1 of 2 detected) is below 60%"
gate_run "$fx/at-threshold.json" 0
expect "exactly 60% -> pass" 0
has "at threshold: score shown" "diff mutation score 60.00% (3 of 5 detected), threshold 60%"
gate_run "$fx/killed.json" 3
expect "runner crash with a passing report -> fail" 1
has "runner crash: reason" "runner failure: Stryker exited 3"
gate_run "" 0
expect "runner exits 0 but writes no report -> fail" 1
has "no report: reason" "runner failure: no readable report"
gate_run "$fx/errors-only.json" 0
expect "only errored mutants -> fail" 1
has "errors only: scored as undetected" "diff mutation score 0.00% (0 of 2 detected) is below 60%"
gate_run "$fx/ignored.json" 0
expect "1 Killed + 5 Ignored -> fail (Ignored counts as undetected)" 1
has "ignored: scored as undetected" "diff mutation score 16.67% (1 of 6 detected) is below 60%"
has "ignored: mutant listed" "Ignored: cli/src/a.ts:3:3 ConditionalExpression"
gate_run "$fx/runtime-error.json" 0
expect "1 Killed + 5 RuntimeError -> fail (RuntimeError counts as undetected)" 1
has "runtime error: scored as undetected" "diff mutation score 16.67% (1 of 6 detected) is below 60%"
gate_run "$fx/unknown-status.json" 0
expect "unknown mutant status -> fail" 1
has "unknown status: reason" 'unknown mutant status "Pending"'
gate_run "$fx/empty.json" 0
expect "no mutant in the changed lines -> pass" 0
has "empty report: reason" "no mutant in the changed lines"

echo "diff scoping"
gate_run "$fx/killed.json" 0
logged "only changed and added cli/src lines, no deletion, no .d.ts, nothing outside cli/src" \
	"args=run $here/cli/mutation/stryker.config.mjs --mutate cli/src/a.ts:2-4,cli/src/sub/b.ts:5-5"
g config diff.noprefix true
gate_run "$fx/killed.json" 0
g config --unset diff.noprefix
expect "diff.noprefix=true -> still scoped" 0
logged "diff.noprefix=true: same ranges" \
	"args=run $here/cli/mutation/stryker.config.mjs --mutate cli/src/a.ts:2-4,cli/src/sub/b.ts:5-5"
g checkout -q spaced
gate_run "$fx/killed.json" 0 base spaced
expect "path with a space -> scoped and run" 0
logged "path with a space: range passed" "args=run $here/cli/mutation/stryker.config.mjs --mutate cli/src/with space.ts:1-2"
g checkout -q unicode
gate_run "$fx/killed.json" 0 base unicode
expect "non-ASCII path -> scoped and run" 0
logged "non-ASCII path: range passed" "args=run $here/cli/mutation/stryker.config.mjs --mutate cli/src/thử.ts:1-2"
g checkout -q comma
gate_run "$fx/killed.json" 0 base comma
expect "path with a comma -> fail closed" 1
has "comma: reason" "cannot pass cli/src/a,b.ts to Stryker"
if [ -s "$tmp/stub.log" ]; then bad "comma: Stryker was run"; else ok "comma: Stryker not run"; fi
g checkout -q bracket
gate_run "$fx/killed.json" 0 base bracket
expect "path with a glob character -> fail closed" 1
has "bracket: reason" "cannot pass cli/src/x[1].ts to Stryker"
g checkout -q docs-only
gate_run "$fx/survived.json" 0 base docs-only
expect "no cli/src change -> pass without running Stryker" 0
has "no cli/src change: reason" "no changed line in cli/src"
if [ -s "$tmp/stub.log" ]; then bad "no cli/src change: Stryker was run"; else ok "no cli/src change: Stryker not run"; fi
gate_run "$fx/killed.json" 0 no-such-base docs-only
expect "unknown base ref -> fail" 1
has "unknown base ref: reason" "base no-such-base is not a commit here"
gate_run "$fx/killed.json" 0 base head
expect "head not checked out -> fail" 1
has "head not checked out: reason" "is not checked out"
g checkout -q head

echo "sandbox"
printf 'uncommitted\n' >"$repo/cli/src/a.ts" # the copy must come from head, not the working tree
gate_run "$fx/killed.json" 0
g checkout -q -- cli/src/a.ts
sandbox_dir=$(sed -n 's/^MUTATION_GATE_REPORT=\(.*\)\/report\.json$/\1/p' "$tmp/stub.log")
if [ -n "$sandbox_dir" ]; then ok "report path inside a sandbox directory"; else bad "report path inside a sandbox directory: $(cat "$tmp/stub.log")"; fi
logged "HOME is a throwaway directory" "HOME=$sandbox_dir/home"
logged "XDG_CONFIG_HOME is a throwaway directory" "XDG_CONFIG_HOME=$sandbox_dir/config"
logged "TMPDIR is a throwaway directory" "TMPDIR=$sandbox_dir/tmp"
logged "Stryker's sandbox lives under the throwaway TMPDIR" "MUTATION_GATE_TEMP_DIR=$sandbox_dir/tmp/stryker"
logged "Stryker runs in an archive copy of head inside the sandbox" "cwd=$sandbox_dir/repo"
if [ "$(cat "$tmp/stub.a.ts" 2>/dev/null)" = "$(git -C "$repo" show head:cli/src/a.ts)" ]; then ok "archive copy holds head's cli/src"; else bad "archive copy holds head's cli/src: $(cat "$tmp/stub.a.ts" 2>/dev/null)"; fi
case "$sandbox_dir" in "$HOME" | "$HOME"/.config* | "") bad "sandbox is not the real HOME: $sandbox_dir" ;; *) ok "sandbox is not the real HOME" ;; esac
if [ -n "$sandbox_dir" ] && [ ! -e "$sandbox_dir" ]; then ok "sandbox removed after the run"; else bad "sandbox removed after the run: $sandbox_dir"; fi

echo "mutation-gate: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
