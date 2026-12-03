#!/usr/bin/env bash
# Diff-scoped mutation gate for cli/src (plan R10; decisions Q7, Q8, Q32).
#
# Usage: bash scripts/ci/mutation-gate.sh <base> <head>
#   Run from a checkout of <head>. Mutates only the lines of cli/src/**/*.ts (not *.d.ts) that
#   <base>...<head> adds or changes, with StrykerJS and @hughescr/stryker-bun-runner from the
#   cli/mutation workspace (its own package.json and bun.lock, typescript 6 for the runner).
#   Stryker runs in a `git archive <head>` copy of the whole repository, because cli tests read
#   files outside cli/ (cli/docs, .monows), and runs every test file under cli/, as `bun test` in
#   cli/ does.
#   Setup once: (cd cli/mutation && bun install --frozen-lockfile). Needs Bun >= 1.4 and Node >= 22.
#
# Verdict (Q32), fail closed:
#   - FAIL when the diff mutation score, (Killed + Timeout) / all mutants on the changed lines, is
#     below 60%. Every other status counts as undetected: Survived, NoCoverage, Ignored (so a
#     `// Stryker disable` comment cannot lift the score), CompileError and RuntimeError.
#   - FAIL when the runner fails: Stryker exits non-zero, or writes no readable report, or reports
#     a status this gate does not know.
#   - FAIL when a changed cli/src .ts path holds a comma or a glob character, which Stryker's
#     --mutate list cannot carry.
#   - PASS when no cli/src line changed, or the changed lines hold no mutant.
#
# Sandbox: Stryker and every test it runs get HOME, XDG_CONFIG_HOME and TMPDIR pointed at fresh
# throwaway directories, and Stryker's own sandbox lives under that TMPDIR, so a mutant of the
# registry path cannot write into the real ~/.config/zharness (plan Q8).
#
# Stub for fixtures (scripts/ci/test-mutation-gate.sh): MUTATION_GATE_STRYKER names an executable
# run in place of Stryker, with the same arguments (run <config> --mutate <ranges>), the same
# working directory (the archive copy of <head>) and the same environment, including
# MUTATION_GATE_REPORT, the path where it must write the Stryker JSON report.
set -euo pipefail

THRESHOLD=60

if [ "$#" -ne 2 ]; then
	echo "usage: bash scripts/ci/mutation-gate.sh <base> <head>" >&2
	exit 2
fi
base=$1
head=$2

here=$(cd "$(dirname "$0")/../.." && pwd)
workspace="$here/cli/mutation"
root=$(git rev-parse --show-toplevel)

if ! git -C "$root" rev-parse --quiet --verify "$base^{commit}" >/dev/null; then
	echo "mutation gate: FAIL: base $base is not a commit here (fetch it first)" >&2
	exit 1
fi
head_sha=$(git -C "$root" rev-parse --verify "$head^{commit}")
checked_out=$(git -C "$root" rev-parse HEAD)
if [ "$head_sha" != "$checked_out" ]; then
	echo "mutation gate: FAIL: $head ($head_sha) is not checked out (HEAD is $checked_out)" >&2
	exit 1
fi

# mktemp -d makes the directory 0700; the subdirectories are 0700 too, because the Bun runner
# refuses a TMPDIR that another user can write (UnsafeTempDirError).
# Resolve symlinks: macOS mktemp returns /var/folders/..., a symlink to /private/var, and tests
# that compare paths fail inside an unresolved sandbox.
sandbox=$(cd "$(mktemp -d)" && pwd -P)
cleanup() { if command -v trash >/dev/null 2>&1; then trash "$sandbox" 2>/dev/null || true; else rm -rf "${sandbox:?}"; fi; }
trap cleanup EXIT
mkdir -m 700 "$sandbox/home" "$sandbox/config" "$sandbox/tmp" "$sandbox/repo"
report="$sandbox/report.json"

# Changed line ranges, as Stryker --mutate entries: cli/src/a.ts:12-14. Paths come NUL-separated
# from --name-only -z, so a space or a non-ASCII byte (core.quotePath) cannot hide a file; each
# file's hunks come from its own diff, read only for their @@ headers, with diff.noprefix off.
# A path that Stryker's comma-separated glob list cannot carry fails the gate (fail closed).
gitdiff() { git -C "$root" -c core.quotePath=false -c diff.noprefix=false diff --no-color --no-ext-diff --no-renames "$@"; }
names="$sandbox/changed-paths"
gitdiff --name-only -z --diff-filter=AM "$base...$head" -- cli/src >"$names"
ranges=""
while IFS= read -r -d '' path; do
	case "$path" in cli/src/*.d.ts) continue ;; cli/src/*.ts) ;; *) continue ;; esac
	case "$path" in
	*[,\*\?\[\]\{\}\(\)\!]* | *$'\n'*)
		echo "mutation gate: FAIL: cannot pass $path to Stryker: its name holds a comma or a glob character" >&2
		exit 1
		;;
	esac
	hunks=$(gitdiff -U0 "$base...$head" -- "$path" | awk '
		/^@@ / {
			split($3, plus, ",")
			start = substr(plus[1], 2) + 0
			count = (2 in plus) ? plus[2] + 0 : 1
			if (count > 0) printf "%d-%d\n", start, start + count - 1
		}
	')
	if [ -z "$hunks" ]; then continue; fi
	while IFS= read -r span; do
		ranges="${ranges:+$ranges,}$path:$span"
	done <<EOF
$hunks
EOF
done <"$names"

if [ -z "$ranges" ]; then
	echo "mutation gate: PASS: no changed line in cli/src/**/*.ts between $base and $head"
	exit 0
fi
echo "mutation gate: mutating $ranges"

if [ -n "${MUTATION_GATE_STRYKER:-}" ]; then
	stryker=$MUTATION_GATE_STRYKER
else
	stryker="$workspace/node_modules/.bin/stryker"
	if [ ! -x "$stryker" ]; then
		echo "mutation gate: FAIL: runner missing: run (cd cli/mutation && bun install --frozen-lockfile)" >&2
		exit 1
	fi
fi

git -C "$root" archive --format=tar "$head_sha" | tar -x -C "$sandbox/repo"

rc=0
(
	cd "$sandbox/repo"
	export HOME="$sandbox/home" XDG_CONFIG_HOME="$sandbox/config" TMPDIR="$sandbox/tmp"
	export MUTATION_GATE_REPORT="$report" MUTATION_GATE_TEMP_DIR="$sandbox/tmp/stryker"
	"$stryker" run "$workspace/stryker.config.mjs" --mutate "$ranges"
) || rc=$?
if [ "$rc" -ne 0 ]; then
	echo "mutation gate: FAIL: runner failure: Stryker exited $rc" >&2
	exit 1
fi

rc=0
bun "$workspace/score.ts" "$report" "$THRESHOLD" || rc=$?
if [ "$rc" -ne 0 ]; then exit 1; fi
