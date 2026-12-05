#!/usr/bin/env bash
# Consumer transcript for zhrn plan (plan zhrn-plan-state, R9, task consumer/T2).
# Builds zhrn from cli/ on a bare checkout, then in a throwaway consumer repo:
#   install -> plan new -> gate -> close, each committed through the installed hooks,
#   a push through pre-push, the refusals without zhrn on PATH and with a too-old zhrn,
#   then uninstall with no driver, attribute or hook left and git status clean.
# Prints a transcript suitable for the PR body; any missing step fails with FAIL.
# Run: bash scripts/ci/test-plan-consumer.sh
set -euo pipefail

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
	sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
	exit 0
fi

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Run from inside a Git hook, the caller's GIT_DIR/GIT_INDEX_FILE would steer
# every git command below into the calling repository.
# shellcheck disable=SC2046
unset $(git -C "$REPO" rev-parse --local-env-vars)

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

die() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}

LAST_OUT=""
# step <expected rc | nonzero> <command...>: prints the command, its output and rc.
step() {
	local want=$1 out rc=0
	shift
	printf '$ %s\n' "$*"
	out=$("$@" 2>&1) || rc=$?
	if [ -n "$out" ]; then
		printf '%s\n' "$out" | sed -e "s#$T#<tmp>#g" -e 's/^/    /'
	fi
	printf '    [rc=%s]\n' "$rc"
	LAST_OUT=$out
	if [ "$want" = nonzero ]; then
		[ "$rc" -ne 0 ] || die "expected a refusal (rc!=0): $*"
	else
		[ "$rc" -eq "$want" ] || die "expected rc=$want, got rc=$rc: $*"
	fi
}

expect_out() { # expect_out <fixed string> <what>
	grep -qF -- "$1" <<<"$LAST_OUT" || die "$2: output lacks '$1'"
}

section() { printf '\n## %s\n' "$*"; }

# ── Build zhrn from cli/ ─────────────────────────────────────────────────────
section "build zhrn from cli/"
command -v bun >/dev/null || die "bun not on PATH"
if [ ! -d "$REPO/cli/node_modules" ]; then
	(cd "$REPO/cli" && bun install --frozen-lockfile >/dev/null) || die "bun install failed"
fi
mkdir -p "$T/bin"
(cd "$REPO/cli" && bun build src/cli.ts --compile --outfile "$T/bin/zhrn" >/dev/null) ||
	die "bun build of cli/src/cli.ts failed"
[ -x "$T/bin/zhrn" ] || die "built zhrn is not executable"
echo "built: <tmp>/bin/zhrn from $(git -C "$REPO" rev-parse --short HEAD)"

# PATH without any zhrn: keep every directory that does not hold one.
NOZHRN_PATH=""
IFS=: read -r -a path_dirs <<<"$PATH"
for d in "${path_dirs[@]}"; do
	if [ -n "$d" ] && [ ! -x "$d/zhrn" ]; then
		NOZHRN_PATH="${NOZHRN_PATH:+$NOZHRN_PATH:}$d"
	fi
done
export PATH="$T/bin:$NOZHRN_PATH"
command -v git >/dev/null || die "git not on the zhrn-free PATH"

# Isolate the consumer from this machine: home, global git config, zhrn registry.
export HOME="$T/home" XDG_CONFIG_HOME="$T/config"
mkdir -p "$HOME" "$XDG_CONFIG_HOME"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$T/gitconfig"
git config --file "$GIT_CONFIG_GLOBAL" user.name "consumer"
git config --file "$GIT_CONFIG_GLOBAL" user.email "consumer@example.invalid"
git config --file "$GIT_CONFIG_GLOBAL" init.defaultBranch main
git config --file "$GIT_CONFIG_GLOBAL" commit.gpgsign false

nozhrn() { PATH="$NOZHRN_PATH" "$@"; }
mkdir -p "$T/old"
cat >"$T/old/zhrn" <<'OLD'
#!/bin/sh
# A zhrn from before the plan subcommand: every plan call is unknown.
echo "zhrn: unknown command: $1" >&2
exit 2
OLD
chmod +x "$T/old/zhrn"
oldzhrn() { PATH="$T/old:$NOZHRN_PATH" "$@"; }

HOOKS="pre-commit prepare-commit-msg commit-msg pre-merge-commit pre-push"
PLAN=.monows/plans/active/demo.md

# ── Consumer repository ─────────────────────────────────────────────────────
section "consumer repository"
C="$T/consumer"
git init -q --bare "$T/remote.git"
git init -q "$C"
cd "$C"
git remote add origin "$T/remote.git"
echo "# consumer" >README.md
git add README.md
git commit -q -m "chore: initial commit"
# The default branch the guard forks from: without origin/<branch> it fails closed (R7).
git push -q origin HEAD:refs/heads/main
echo "consumer at <tmp>/consumer, remote <tmp>/remote.git"

section "zhrn install"
step 0 zhrn install
# After install: the installer may point core.hooksPath elsewhere.
HOOK_DIR="$(git rev-parse --path-format=absolute --git-path hooks)"
for h in $HOOKS; do
	[ -x "$HOOK_DIR/$h" ] || die "install: hook $h missing or not executable"
	grep -q 'zhrn' "$HOOK_DIR/$h" || die "install: hook $h does not call zhrn"
done
grep -q 'zhrn plan guard' "$HOOK_DIR/pre-commit" || die "install: pre-commit does not call zhrn plan guard"
echo "hooks: $HOOKS (all executable, all call zhrn)"
step 0 grep -n 'merge=zhrn-plan' .gitattributes
expect_out '.monows/plans/**/*.md merge=zhrn-plan' ".gitattributes"
step 0 git config --get merge.zhrn-plan.driver
[ "$LAST_OUT" = 'zhrn plan merge %O %A %B %P' ] || die "merge driver is '$LAST_OUT'"
step 0 git config --get merge.zhrn-plan.name

section "plan new, committed through the hooks"
step 0 zhrn plan new demo --lane tiny --phase build --classes output --proof 'test -f README.md'
[ -f "$PLAN" ] || die "plan new did not create $PLAN"
step 0 sed -n '1,/^---$/p' "$PLAN"
step 0 git add "$PLAN"
step 0 git commit -m "feat: start the demo plan"

section "gate build"
step 0 zhrn plan gate build --verdict APPROVED --mode gate --judge same-session --judge-model test-model
step 0 git add "$PLAN"
step 0 git commit -m "feat: gate the demo build phase"
step 0 git log -1 --format=%B
expect_out 'Plan: demo phase: build' "prepare-commit-msg trailer"
step 0 zhrn plan status

section "close"
step 0 zhrn plan close
grep -q '^close: [0-9a-f]\{40\}$' "$PLAN" || die "close: no close line in $PLAN"
step 0 git add "$PLAN"
step 0 git commit -m "feat: close the demo plan"

section "push through pre-push"
step 0 git push -q origin HEAD:refs/heads/main

section "without zhrn on PATH"
echo "notes" >notes.txt
step 0 nozhrn git add notes.txt
step 0 nozhrn git commit -m "docs: add notes"
head_before="$(git rev-parse HEAD)"
printf '\nA body line.\n' >>"$PLAN"
step 0 git add "$PLAN"
step nonzero nozhrn git commit -m "docs: touch the plan without zhrn"
expect_out 'install-zhrn.sh' "PATH-less refusal names the install command"
[ "$(git rev-parse HEAD)" = "$head_before" ] || die "PATH-less plan commit landed"
step 0 nozhrn git push -q origin HEAD:refs/heads/main

section "zhrn in ~/.local/bin but off PATH"
mkdir -p "$HOME/.local/bin"
cp "$T/bin/zhrn" "$HOME/.local/bin/zhrn"
step nonzero nozhrn git commit -m "docs: touch the plan with zhrn off PATH"
# shellcheck disable=SC2016 # the fix line names $PATH literally
expect_out '.local/bin:$PATH' "off-PATH refusal names the PATH fix"
[ "$(git rev-parse HEAD)" = "$head_before" ] || die "off-PATH plan commit landed"
rm -f "$HOME/.local/bin/zhrn"

section "too-old zhrn (plan --help fails)"
step nonzero oldzhrn zhrn plan --help
step nonzero oldzhrn git commit -m "docs: touch the plan with an old zhrn"
expect_out 'install-zhrn.sh' "too-old refusal names the upgrade command"
[ "$(git rev-parse HEAD)" = "$head_before" ] || die "too-old plan commit landed"
step 0 git restore --staged --worktree "$PLAN"
echo "more" >>notes.txt
step 0 oldzhrn git commit -am "docs: more notes"
step 0 oldzhrn git push -q origin HEAD:refs/heads/main

section "zhrn uninstall"
step 0 zhrn uninstall
for h in $HOOKS; do
	if [ -e "$HOOK_DIR/$h" ] && grep -q 'zhrn' "$HOOK_DIR/$h"; then
		die "uninstall: hook $h still calls zhrn"
	fi
done
if git config --get-regexp '^merge\.zhrn-plan\.' >/dev/null; then
	die "uninstall: merge.zhrn-plan config left: $(git config --get-regexp '^merge\.zhrn-plan\.')"
fi
if [ -e .gitattributes ] && grep -q 'zhrn-plan' .gitattributes; then
	die "uninstall: .gitattributes still names zhrn-plan"
fi
step 0 git status --porcelain
[ -z "$LAST_OUT" ] || die "uninstall: git status not clean"
step 0 git log --oneline
echo
echo "PASS: consumer install, new, gate, close, push, refusals and uninstall"
