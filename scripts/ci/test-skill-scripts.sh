#!/usr/bin/env bash
# Fixture tests for skill scripts: one hit and one miss case per script.
# Run: bash scripts/ci/test-skill-scripts.sh
# SKILL_SCRIPTS_ROOT points at an alternate tree holding skills/ (mutation checks).
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
root=${SKILL_SCRIPTS_ROOT:-$here}
fx="$here/scripts/ci/fixtures/skill-scripts"
# Run from inside a Git hook, the caller's GIT_* would steer fixture repos.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

tmp=$(mktemp -d)
cleanup() { if command -v trash >/dev/null 2>&1; then trash "$tmp" 2>/dev/null || true; else rm -rf "${tmp:?}"; fi; }
trap cleanup EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok  - $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL - $1"; }

out=""
rc=0
run() { rc=0; out=$("$@" 2>&1) || rc=$?; }
expect() { # <name> <want-rc>
	if [ "$rc" -eq "$2" ]; then ok "$1 (rc=$rc)"; else bad "$1: want rc=$2, got rc=$rc: $out"; fi
}

newrepo() { rm -rf "${tmp:?}/r"; mkdir "$tmp/r"; git -C "$tmp/r" init -q; }

scan="$root/skills/tools/git/scripts/scan-staged.sh"
group="$root/skills/tools/git/scripts/group-staged.sh"
lint="$root/skills/reason/ambition/scripts/lint-prompt.sh"
ghs="$root/skills/tools/librarian/scripts/gh-search.sh"
fetch="$root/skills/tools/read/scripts/fetch.sh"
digest="$root/skills/stages/retro/scripts/session-digest.py"
prs="$root/skills/poteto/scripts/pr-state.sh"

# scan-staged.sh
secret="AKIA$(printf 'A%.0s' $(seq 16))"
newrepo
printf 'key = %s\n' "$secret" > "$tmp/r/cfg.txt"
git -C "$tmp/r" add cfg.txt
run bash -c "cd '$tmp/r' && bash '$scan'"
expect "scan-staged hit: staged AKIA key" 1
case "$out" in *cfg.txt:1*) ok "scan-staged hit prints file:line" ;; *) bad "scan-staged hit missing file:line: $out" ;; esac
case "$out" in *"$secret"*) bad "scan-staged leaked the key value" ;; *) ok "scan-staged hides the key value" ;; esac
newrepo
echo "hello world" > "$tmp/r/a.txt"
git -C "$tmp/r" add a.txt
run bash -c "cd '$tmp/r' && bash '$scan'"
expect "scan-staged miss: clean stage" 0
run bash -c "cd '$tmp' && GIT_CEILING_DIRECTORIES='$tmp' bash '$scan'"
expect "scan-staged usage: outside a repo" 2

# group-staged.sh
newrepo
mkdir "$tmp/r/src"
echo '{}' > "$tmp/r/package.json"
echo '# d' > "$tmp/r/README.md"
echo 'x' > "$tmp/r/src/app.js"
git -C "$tmp/r" add -A
run bash -c "cd '$tmp/r' && bash '$group'"
expect "group-staged hit: mixed stage" 0
want=$'code: src/app.js\ndeps: package.json\ndocs: README.md'
if [ "$(printf '%s\n' "$out" | sort)" = "$(printf '%s\n' "$want" | sort)" ]; then
	ok "group-staged classifies deps/docs/code"
else
	bad "group-staged output: $out"
fi
newrepo
run bash -c "cd '$tmp/r' && bash '$group'"
expect "group-staged miss: empty stage" 0
if [ -z "$out" ]; then ok "group-staged empty stage prints nothing"; else bad "group-staged empty output: $out"; fi
run bash -c "cd '$tmp' && GIT_CEILING_DIRECTORIES='$tmp' bash '$group'"
expect "group-staged usage: outside a repo" 2

# lint-prompt.sh
run bash "$lint" "$fx/bad-prompt.txt"
expect "lint-prompt hit: missing slots" 1
case "$out" in *"Instruments: missing"*) ok "lint-prompt names the missing slot" ;; *) bad "lint-prompt output: $out" ;; esac
run bash "$lint" "$fx/good-prompt.txt"
expect "lint-prompt miss: complete prompt" 0
run bash "$lint" --lens bogus "$fx/good-prompt.txt"
expect "lint-prompt usage: bad lens" 2

# gh-search.sh, offline usage only
run bash "$ghs"
expect "gh-search usage: no command" 2
run bash "$ghs" bogus
expect "gh-search usage: unknown command" 2

# fetch.sh, offline usage only
run bash "$fetch"
if [ "$rc" -ne 0 ]; then ok "fetch usage: no URL (rc=$rc)"; else bad "fetch accepted no URL"; fi
case "$out" in *Usage*) ok "fetch usage message printed" ;; *) bad "fetch usage message missing: $out" ;; esac

# session-digest.py
run python3 -I "$digest" "$fx/session.jsonl"
expect "session-digest hit: fixture log" 0
case "$out" in *"Bash: boom"*) ok "session-digest reports the errored result" ;; *) bad "session-digest output: $out" ;; esac
: > "$tmp/empty.jsonl"
run python3 -I "$digest" "$tmp/empty.jsonl"
expect "session-digest miss: empty log" 0
case "$out" in *"tool calls: 0"*) ok "session-digest empty log counts zero" ;; *) bad "session-digest empty output: $out" ;; esac
run python3 -I "$digest" no-such-session-id
expect "session-digest usage: unknown session" 1
# session-digest.py --signals: one line per errored result, repeated call (x3+), and gh pr merge
tu() { printf '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"%s","name":"Bash","input":{"command":"%s"}}]}}\n' "$1" "$2"; }
tres() { printf '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"%s","content":"%s","is_error":%s}]}}\n' "$1" "$2" "$3"; }
{
	tu e1 "make"; tres e1 "boom" true
	for i in 1 2 3; do tu "r$i" "cargo test"; tres "r$i" "ok" false; done
	tu m1 "gh pr merge 281 --merge"; tres m1 "merged" false
} > "$tmp/signals.jsonl"
run python3 -I "$digest" --signals "$tmp/signals.jsonl"
expect "session-digest --signals hit: exits 0" 0
case "$out" in *"signal: error tool=Bash result=boom"*) ok "session-digest --signals reports the errored result" ;; *) bad "session-digest --signals error line: $out" ;; esac
case "$out" in *"signal: repeat tool=Bash count=3 input="*"cargo test"*) ok "session-digest --signals reports the repeated call" ;; *) bad "session-digest --signals repeat line: $out" ;; esac
case "$out" in *"signal: merge pr=281 command=gh pr merge 281 --merge"*) ok "session-digest --signals reports the merge with its PR" ;; *) bad "session-digest --signals merge line: $out" ;; esac
if [ "$(printf '%s\n' "$out" | grep -vc '^signal: ')" -eq 0 ]; then ok "session-digest --signals prints only signal lines"; else bad "session-digest --signals extra lines: $out"; fi
{
	tu c1 "make"; tres c1 "ok" false
	tu c2 "cargo test"; tres c2 "ok" false
	tu c3 "cargo test"; tres c3 "ok" false
} > "$tmp/clean.jsonl"
run python3 -I "$digest" --signals "$tmp/clean.jsonl"
expect "session-digest --signals miss: clean log exits 0" 0
if [ -z "$out" ]; then ok "session-digest --signals clean log prints nothing"; else bad "session-digest --signals clean output: $out"; fi
run python3 -I "$digest" "$tmp/signals.jsonl"
if printf '%s\n' "$out" | grep -q '^signal: '; then bad "session-digest default mode printed a signal line: $out"; else ok "session-digest default mode prints no signal lines"; fi
# --since: only records at or after the timestamp count toward any signal
tut() { printf '{"type":"assistant","timestamp":"%s","message":{"content":[{"type":"tool_use","id":"%s","name":"Bash","input":{"command":"%s"}}]}}\n' "$1" "$2" "$3"; }
trest() { printf '{"type":"user","timestamp":"%s","message":{"content":[{"type":"tool_result","tool_use_id":"%s","content":"%s","is_error":%s}]}}\n' "$1" "$2" "$3" "$4"; }
old=2026-11-13T01:00:00.000Z
{
	tut $old o1 "make"; trest $old o1 "boom" true
	for i in 1 2 3; do tut $old "or$i" "cargo test"; trest $old "or$i" "ok" false; done
	tut $old om "gh pr merge 7"; trest $old om "merged" false
} > "$tmp/since.jsonl"
run python3 -I "$digest" --signals --since 2026-11-13T02:00:00Z "$tmp/since.jsonl"
expect "session-digest --since miss: old signals only exits 0" 0
if [ -z "$out" ]; then ok "session-digest --since drops error, repeat and merge before it"; else bad "session-digest --since old output: $out"; fi
cp "$tmp/since.jsonl" "$tmp/since2.jsonl"
{ tut 2026-11-13T02:00:00.000Z n1 "make"; trest 2026-11-13T02:00:00.000Z n1 "fresh" true; } >> "$tmp/since2.jsonl"
run python3 -I "$digest" --signals --since=2026-11-13T02:00:00Z "$tmp/since2.jsonl"
expect "session-digest --since hit: exits 0" 0
if [ "$out" = "signal: error tool=Bash result=fresh" ]; then ok "session-digest --since keeps a record at the timestamp"; else bad "session-digest --since new output: $out"; fi
for v in yesterday 2026-11-13T02:00:00 2026-13-40T99:00:00Z; do
	run python3 -I "$digest" --signals --since "$v" "$tmp/since.jsonl"
	expect "session-digest --since usage: rejects $v" 2
done
run python3 -I "$digest" --since 2026-11-13T02:00:00Z "$tmp/since.jsonl"
expect "session-digest usage: --since without --signals" 2
run python3 -I "$digest" --json --signals "$tmp/signals.jsonl"
expect "session-digest usage: --json with --signals" 2
# exit 1 from a read-only command (no match, files differ) is not a signal; anything else is
{
	tu g1 "grep -n foo a.txt"; tres g1 "Exit code 1" true
	tu g2 "git diff --quiet; rg -n 'a|b' src | head -3"; tres g2 "Exit code 1\\n" true
	tu g3 "make lint"; tres g3 "Exit code 1\\nlint failed" true
	tu g4 "grep -n foo a.txt && make"; tres g4 "Exit code 1\\nmake failed" true
	tu g5 "grep foo missing.txt"; tres g5 "Exit code 2\\nno such file" true
} > "$tmp/readonly.jsonl"
run python3 -I "$digest" --signals "$tmp/readonly.jsonl"
want=$'signal: error tool=Bash result=Exit code 1 lint failed\nsignal: error tool=Bash result=Exit code 1 make failed\nsignal: error tool=Bash result=Exit code 2 no such file'
if [ "$out" = "$want" ]; then ok "session-digest --signals drops read-only exit 1 only"; else bad "session-digest --signals read-only output: $out"; fi
# a failure that only looks read-only is kept (#286): a file operand on a filter,
# find, any redirect (the shell exits 1 when one fails), and a `$(` substitution
{
	tu f1 "wc -l missing.txt"; tres f1 "Exit code 1\\nwc failed" true
	tu f2 "head -3 missing.txt"; tres f2 "Exit code 1\\nhead failed" true
	tu f3 "find /root -name x"; tres f3 "Exit code 1\\nfind failed" true
	tu f4 "echo hi > /etc/nope"; tres f4 "Exit code 1\\nredirect failed" true
	tu f5 "grep foo a 2>/dev/null"; tres f5 "Exit code 1\\nredirected grep" true
	tu f6 'grep -n x $(echo list)'; tres f6 "Exit code 1\\nsubstitution" true
} > "$tmp/readonly-fail.jsonl"
run python3 -I "$digest" --signals "$tmp/readonly-fail.jsonl"
for want in "wc failed" "head failed" "find failed" "redirect failed" "redirected grep" "substitution"; do
	case "$out" in *"signal: error tool=Bash result=Exit code 1 $want"*) ok "session-digest --signals keeps exit 1: $want" ;; *) bad "session-digest --signals dropped exit 1 ($want): $out" ;; esac
done
# a record without a timestamp (stream-json) still counts under --since
{ tu nt1 "make"; tres nt1 "untimed" true; } > "$tmp/untimed.jsonl"
run python3 -I "$digest" --signals --since 2026-11-13T02:00:00Z "$tmp/untimed.jsonl"
if [ "$out" = "signal: error tool=Bash result=untimed" ]; then ok "session-digest --since counts a record without a timestamp"; else bad "session-digest --since untimed output: $out"; fi
# an empty session id fails instead of falling back to the newest log (#286)
mkdir -p "$tmp/home/w"
sd_slug=$(cd "$tmp/home/w" && pwd -P | sed 's/[^A-Za-z0-9]/-/g')
mkdir -p "$tmp/home/.claude/projects/$sd_slug" && cp "$tmp/signals.jsonl" "$tmp/home/.claude/projects/$sd_slug/s.jsonl"
run bash -c "cd '$tmp/home/w' && HOME='$tmp/home' python3 -I '$digest' --signals"
expect "session-digest no argument: newest log in the sandbox" 0
run bash -c "cd '$tmp/home/w' && HOME='$tmp/home' python3 -I '$digest' --signals ''"
expect "session-digest usage: an empty session id fails" 1
case "$out" in *"empty session id"*) ok "session-digest names the empty session id" ;; *) bad "session-digest empty id output: $out" ;; esac
# repeats key on the exact input: two inputs sharing their first 250 chars, twice each, are no loop
long=$(printf 'x%.0s' $(seq 250))
{ for i in 1 2; do tu "la$i" "echo $long A"; tres "la$i" ok false; tu "lb$i" "echo $long B"; tres "lb$i" ok false; done; } > "$tmp/long.jsonl"
run python3 -I "$digest" --signals "$tmp/long.jsonl"
if [ -z "$out" ]; then ok "session-digest --signals keys repeats on the untruncated input"; else bad "session-digest --signals long-input output: $out"; fi
# the merged PR: stop at a separator (attached or not), see gh after cd &&, unwrap a subshell
{
	tu p1 "gh pr merge --merge && gh pr view 280"; tres p1 ok false
	tu p2 "gh pr merge --merge; gh pr view 281"; tres p2 ok false
	tu p3 "(gh pr merge 11)"; tres p3 ok false
	tu p4 "cd x && gh pr merge 5"; tres p4 ok false
} > "$tmp/merge.jsonl"
run python3 -I "$digest" --signals "$tmp/merge.jsonl"
for want in "pr=? command=gh pr merge --merge && gh pr view 280" "pr=? command=gh pr merge --merge; gh pr view 281" "pr=11 command=(gh pr merge 11)" "pr=5 command=cd x && gh pr merge 5"; do
	case "$out" in *"signal: merge $want"*) ok "session-digest --signals merge $want" ;; *) bad "session-digest --signals merge $want: $out" ;; esac
done

# pr-state.sh, against the fake gh on PATH (no network)
prbin="$fx/pr-state-bin"
run env PATH="$prbin:$PATH" bash "$prs" 1 2
expect "pr-state hit: PRs 1 2" 0
want=$'1\tOPEN\t1111111111111111111111111111111111111111\t4\t1\t1\t2026-11-19T16:07:50Z\n2\tMERGED\t2222222222222222222222222222222222222222\t4\t2\t2\t2026-11-20T09:05:00Z'
if [ "$out" = "$want" ]; then ok "pr-state rows: latest run per check, in argument order"; else bad "pr-state rows: $out"; fi
run env PATH="$prbin:$PATH" bash "$prs" 1 3
expect "pr-state error row: PR 3 fails" 1
case "$out" in "1	OPEN	"*) ok "pr-state keeps PR 1's row before the error" ;; *) bad "pr-state lost PR 1's row: $out" ;; esac
case "$out" in *$'\n3\tERROR\t'*"Could not resolve"*) ok "pr-state prints an error row for PR 3" ;; *) bad "pr-state error row: $out" ;; esac
run bash "$prs"
expect "pr-state usage: no argument" 2

# plan-step.sh: one plan transition per call, proved by reading the plan back
# (plan-io-turns R1). Every call runs on a fixture copy inside a temp repo.
step="$root/skills/stages/work/scripts/plan-step.sh"
psfx="$fx/plan-step"
psp="$tmp/ps/.monows/plans/active/p.md"
psrepo() { # a fresh repo whose one active plan is the committed fixture plan
	rm -rf "${tmp:?}/ps"
	mkdir -p "$tmp/ps/.monows/plans/active"
	cp "$psfx/plan.md" "$psp"
	chmod u+w "$psp" # a read-only checkout carries 0444 into the copy
	git -C "$tmp/ps" init -q
	git -C "$tmp/ps" config user.email fixture@example.invalid
	git -C "$tmp/ps" config user.name fixture
	git -C "$tmp/ps" add -A
	git -C "$tmp/ps" commit -qm base
}
pstep() { run bash -c 'd=$1; shift; cd "$d" && exec bash "$@"' _ "$tmp/ps" "$step" "$@"; }
pssec() { awk -v h="$2" '/^## /{on=($0==h); next} on' "$1"; }
psrest() { # the plan outside Log, Validation and Current State, beta's status line masked
	awk '/^## /{sec=$0} sec=="## Log"||sec=="## Validation"||sec=="## Current State and Next Action"{next}
		/^- phase_slug:/{b=($0 ~ /beta/)} b && /^[[:space:]]+status:/{print "  status: <beta>"; b=0; next} {print}' "$1"
}
pslast() { pssec "$psp" "## Log" | grep '^- ' | tail -1; }
psvtail() { pssec "$psp" "## Validation" | grep '^- ' | tail -1; }
cat > "$tmp/psguard.sh" <<'EOF'
# <checkout> <repo>: stage the repo and run the pre-commit plan guards on its active plan
set -u
g=$(mktemp)
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$1/scripts/install-git-hooks.sh" > "$g"
# shellcheck disable=SC1090
. "$g"
for f in zharness_guard_plan_shape zharness_guard_append_only zharness_guard_baseline zhuards_guard_plans; do
	type "$f" >/dev/null 2>&1 || { echo "the ZGUARD-CORE extraction lacks $f"; exit 3; }
done
cd "$2" || exit 3
git add -A
git diff --cached --quiet && { echo "nothing staged: the plan was not written"; exit 4; }
d=$(mktemp -d)
ZHARNESS_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d"
EOF
tsre='[0-9]\{4\}-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z'

# usage errors exit 2 and write nothing
psrepo
psbad=""
for a in "" "start" "bogus beta" "start be/ta" "done beta" "gate beta" "start beta --bogus" "close beta --entry x" "start beta a.md b.md"; do
	# shellcheck disable=SC2086
	pstep $a
	[ "$rc" -eq 2 ] || psbad="$psbad [$a]=$rc"
done
pstep gate beta --entry "$psfx/gate-request-changes.md"
[ "$rc" -eq 2 ] || psbad="$psbad [gate REQUEST_CHANGES without --blockers]=$rc"
# shellcheck disable=SC2016 # literal backticks
printf '%s\n' '- phase `gamma` — verdict: APPROVED — mode: gate' > "$tmp/ps-wrong.md"
pstep gate beta --entry "$tmp/ps-wrong.md"
[ "$rc" -eq 2 ] || psbad="$psbad [gate entry for another phase]=$rc"
cmp -s "$psfx/plan.md" "$psp" || psbad="$psbad plan-changed"
out="usage cases not exiting 2:$psbad"
if [ -z "$psbad" ]; then rc=2; else rc=1; fi
expect "plan-step usage: a bad call exits 2 and writes nothing" 2

# a failed precondition: start gamma while beta is planned
pstep start gamma
expect "plan-step precondition: start gamma before its depends_on beta is done" 1
case "$out" in *"depends_on phase beta"*"- active_phase: alpha"*"phase beta: planned"*"phase gamma: planned"*) ok "plan-step precondition prints the reason, Current State and phase statuses" ;; *) bad "plan-step precondition output: $out" ;; esac
if cmp -s "$psfx/plan.md" "$psp"; then ok "plan-step precondition leaves the plan unchanged"; else bad "plan-step precondition changed the plan"; fi

# a read-back mismatch: Current State has no lifecycle_status line to write
grep -v '^- lifecycle_status:' "$psfx/plan.md" > "$psp"
cp "$psp" "$tmp/ps-before.md"
pstep start beta
expect "plan-step read-back: a mismatch exits 1 (no lifecycle_status line to write)" 1
case "$out" in *"read-back"*"lifecycle_status"*"- active_phase: alpha"*"phase beta: planned"*) ok "plan-step read-back mismatch prints the mismatch, Current State and phase statuses" ;; *) bad "plan-step read-back output: $out" ;; esac
if cmp -s "$tmp/ps-before.md" "$psp"; then ok "plan-step read-back mismatch leaves the plan unchanged"; else bad "plan-step read-back mismatch changed the plan"; fi
psleft=""; for f in "$tmp/ps/.monows/plans/active"/.plan-step.*; do [ -e "$f" ] && psleft=$f; done
if [ -n "$psleft" ]; then bad "plan-step left a temp file behind: $psleft"; else ok "plan-step leaves no temp file behind"; fi

# start, done, gate (REQUEST_CHANGES, then APPROVED), close on one plan
psrepo
pstep start beta --next "write b.txt, then log task T1"
expect "plan-step start: beta planned to in-progress" 0
case "$out" in *"- active_phase: beta"*"- lifecycle_status: in-progress"*"- exact_next_action: write b.txt, then log task T1"*"phase alpha: done"*"phase beta: in-progress"*"phase gamma: planned"*) ok "plan-step start prints Current State and phase statuses" ;; *) bad "plan-step start output: $out" ;; esac
if pslast | grep -q "^- $tsre — beta — start — phase beta started\$"; then ok "plan-step start appends one start entry"; else bad "plan-step start entry: $(pslast)"; fi

# shellcheck disable=SC2016 # literal backticks
printf '%s\n' 'check `test -d .` rc=0; surfaces: b.txt' > "$tmp/ps-done.txt"
pstep "done" beta --task T1 --entry "$tmp/ps-done.txt" --open-items "b.txt has no test"
expect "plan-step done: a task done entry, status unchanged" 0
case "$out" in *"- lifecycle_status: in-progress"*"- open_items: b.txt has no test"*"phase beta: in-progress"*) ok "plan-step done keeps beta in-progress" ;; *) bad "plan-step done output: $out" ;; esac
if pslast | grep -q "^- $tsre — beta/T1 — done — check \`test -d \.\` rc=0; surfaces: b.txt\$"; then ok "plan-step done appends the caller's text"; else bad "plan-step done entry: $(pslast)"; fi

pstep gate beta --entry "$psfx/gate-request-changes.md" --blockers "1. write b.txt"
expect "plan-step gate REQUEST_CHANGES: beta stays in-progress" 0
case "$out" in *"- lifecycle_status: in-progress"*"- blockers: 1. write b.txt"*"phase beta: in-progress"*) ok "plan-step gate REQUEST_CHANGES records the blockers" ;; *) bad "plan-step gate REQUEST_CHANGES output: $out" ;; esac
if psvtail | grep -q "^- $tsre — phase \`beta\` — verdict: REQUEST_CHANGES — mode: gate\$"; then ok "plan-step gate stamps the first line of the entry"; else bad "plan-step gate first line: $(psvtail)"; fi

run bash -c 'd=$1; shift; cd "$d" && exec bash "$@" < "$0"' "$psfx/gate-approved.md" "$tmp/ps" "$step" gate beta --entry - --blockers none --next "close phase beta"
expect "plan-step gate APPROVED: beta in-progress to checked" 0
case "$out" in *"- lifecycle_status: checked"*"- blockers: none"*"phase beta: checked"*) ok "plan-step gate APPROVED prints beta checked" ;; *) bad "plan-step gate APPROVED output: $out" ;; esac
want=$(sed '1d' "$psfx/gate-approved.md")
got=$(pssec "$psp" "## Validation" | awk '/^- /{e=$0; next} e!=""{e=e "\n" $0} END{print e}' | sed '1d;/^$/d')
if [ "$got" = "$want" ]; then ok "plan-step gate appends the entry's sub-bullets byte for byte"; else bad "plan-step gate body: $got"; fi

run bash "$tmp/psguard.sh" "$here" "$tmp/ps"
expect "plan-step ZGUARD-CORE: PLAN-SHAPE, APPEND-ONLY and BASELINE pass after start, done and two gates" 0
git -C "$tmp/ps" commit -q --allow-empty -m gate

pstep close beta --next "start phase gamma"
expect "plan-step close: beta checked to done" 0
case "$out" in *"- lifecycle_status: done"*"- exact_next_action: start phase gamma"*"phase beta: done"*"phase gamma: planned"*"active_plans: 1"*) ok "plan-step close prints Current State, statuses and the active plan count" ;; *) bad "plan-step close output: $out" ;; esac
run bash "$tmp/psguard.sh" "$here" "$tmp/ps"
expect "plan-step ZGUARD-CORE: the guards pass on the closed plan over the committed gate" 0

# the diff: nothing moved outside the lines the transitions own
psok=1
[ "$(psrest "$psfx/plan.md")" = "$(psrest "$psp")" ] || { psok=0; bad "plan-step diff: a line outside the owned sections changed: $(diff <(psrest "$psfx/plan.md") <(psrest "$psp") | head -5)"; }
for h in "## Log" "## Validation"; do
	b=$(pssec "$psfx/plan.md" "$h"); a=$(pssec "$psp" "$h")
	case "$a" in "$b"*) ;; *) psok=0; bad "plan-step diff: $h is not the old section plus appends" ;; esac
done
[ "$(pssec "$psfx/plan.md" "## Log" | grep -c '^- ')" -eq $(( $(pssec "$psp" "## Log" | grep -c '^- ') - 2 )) ] || { psok=0; bad "plan-step diff: ## Log did not gain exactly two entries"; }
[ "$(pssec "$psfx/plan.md" "## Validation" | grep -c '^- ')" -eq $(( $(pssec "$psp" "## Validation" | grep -c '^- ') - 2 )) ] || { psok=0; bad "plan-step diff: ## Validation did not gain exactly two entries"; }
csk() { pssec "$1" "## Current State and Next Action" | sed 's/^\(- [a-z_]*:\).*/\1/'; }
[ "$(csk "$psfx/plan.md")" = "$(csk "$psp")" ] || { psok=0; bad "plan-step diff: Current State gained, lost or reordered a line"; }
rc=$((1 - psok)); out="see the lines above"
expect "plan-step diff: no line changed outside the phase status line, Current State, and the Log and Validation appends" 0

# the guard is not vacuous: a rewritten committed entry is rejected
git -C "$tmp/ps" commit -q --allow-empty -am close
awk '!d && /requests: none/{sub(/none/, "edited"); d=1} {print}' "$psp" > "$tmp/ps-edit.md" && cat "$tmp/ps-edit.md" > "$psp"
run bash "$tmp/psguard.sh" "$here" "$tmp/ps"
expect "plan-step ZGUARD-CORE control: a rewritten committed Validation entry is rejected" 1
case "$out" in *"APPEND-ONLY GUARD REJECTED"*) ok "plan-step ZGUARD-CORE control names APPEND-ONLY" ;; *) bad "plan-step ZGUARD-CORE control output: $out" ;; esac

# close preconditions, and the plan found without a PLAN argument
pstep close beta
expect "plan-step precondition: close on a done phase" 1
printf 'x\n' > "$tmp/ps/.monows/plans/active/q.md"
pstep start gamma
expect "plan-step precondition: two active plans and no PLAN argument" 1
case "$out" in *"found 2"*) ok "plan-step names the active plan count" ;; *) bad "plan-step two-plan output: $out" ;; esac
pstep start gamma "$psp"
expect "plan-step start: an explicit PLAN argument" 0

# fix round 1: every precondition and read-back check has a case that goes red without it
psvariant() { # <awk program>: the repo's plan becomes the fixture rewritten by awk
	psrepo
	awk "$1" "$psfx/plan.md" > "$psp"
}
pschecked() { # beta through start, done and an APPROVED gate; extra args go to the gate
	pstep start beta
	pstep "done" beta --entry "$tmp/ps-done.txt"
	pstep gate beta --entry "$psfx/gate-approved.md" "$@"
	expect "plan-step setup: beta reaches checked" 0
}
psunchanged() { # <label> <before-file>
	if cmp -s "$2" "$psp"; then ok "plan-step $1 leaves the plan unchanged"; else bad "plan-step $1 changed the plan"; fi
}
psmsg() { # <label> <pattern>
	case "$out" in *"$2"*) ok "plan-step $1 names the cause" ;; *) bad "plan-step $1 output: $out" ;; esac
}

psrepo
pstep "done" beta --entry "$tmp/ps-done.txt"
expect "plan-step precondition: done on a planned phase" 1
psmsg "done on a planned phase" "phase beta is 'planned', done needs in-progress"
psunchanged "done on a planned phase" "$psfx/plan.md"

pstep gate beta --entry "$psfx/gate-approved.md"
expect "plan-step precondition: gate on a planned phase" 1
psmsg "gate on a planned phase" "phase beta is 'planned', gate needs in-progress"
psunchanged "gate on a planned phase" "$psfx/plan.md"

psrepo
pschecked --blockers none
cp "$psp" "$tmp/ps-before.md"
pstep start beta
expect "plan-step precondition: start on a checked phase" 1
psmsg "start on a checked phase" "phase beta is 'checked', start needs planned or in-progress"
psunchanged "start on a checked phase" "$tmp/ps-before.md"
pstep close beta
expect "plan-step setup: beta closed" 0
cp "$psp" "$tmp/ps-before.md"
pstep start beta
expect "plan-step precondition: start on a done phase" 1
psmsg "start on a done phase" "phase beta is 'done', start needs planned or in-progress"
psunchanged "start on a done phase" "$tmp/ps-before.md"

psvariant '!/baseline:/ && !/alpha\/T1 — done/'
pstep start beta
expect "plan-step setup: start beta on a plan with no baseline line" 0
cp "$psp" "$tmp/ps-before.md"
pstep "done" beta --entry "$tmp/ps-done.txt"
expect "plan-step precondition: the first done with no baseline line" 1
psmsg "first done with no baseline" "first done needs a baseline"
psunchanged "first done with no baseline" "$tmp/ps-before.md"

# gamma without its depends_on: start refuses while another phase is open,
# and close refuses while an earlier phase is not done
psindep='/^- phase_slug: .gamma.$/ {g = 1} g && /depends_on:/ {sub(/depends_on: .*/, "depends_on: none"); g = 0} {print}'
psvariant "$psindep"
pstep start beta
expect "plan-step setup: start beta with gamma independent" 0
cp "$psp" "$tmp/ps-before.md"
pstep start gamma
expect "plan-step precondition: start gamma while beta is in-progress" 1
psmsg "start while another phase is in-progress" "another phase is open: beta(in-progress)"
psunchanged "start while another phase is in-progress" "$tmp/ps-before.md"
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-approved.md"
expect "plan-step setup: beta checked with gamma independent" 0
pstep start gamma
expect "plan-step start: gamma while beta is checked (a checked phase does not block a start)" 0

psvariant "$psindep"
# shellcheck disable=SC2016 # literal backticks
sed 's/phase .beta./phase `gamma`/' "$psfx/gate-approved.md" > "$tmp/ps-gamma.md"
pstep start gamma
pstep "done" gamma --entry "$tmp/ps-done.txt"
pstep gate gamma --entry "$tmp/ps-gamma.md"
expect "plan-step setup: gamma checked while beta is planned" 0
cp "$psp" "$tmp/ps-before.md"
pstep close gamma
expect "plan-step precondition: close gamma while the earlier beta is not done" 1
psmsg "close with an earlier phase open" "earlier phases not done: beta"
psunchanged "close with an earlier phase open" "$tmp/ps-before.md"

# close refuses when the phase's latest verdict is REQUEST_CHANGES, or a blocker is open
psrepo
pschecked --blockers none
# shellcheck disable=SC2016 # literal backticks
{ printf '%s\n' '- 2026-01-02T00:00:00Z — phase `beta` — verdict: REQUEST_CHANGES — mode: gate'; sed '1d' "$psfx/gate-request-changes.md"; } > "$tmp/ps-rc.md"
awk -v f="$tmp/ps-rc.md" 'function add(  l) { print ""; while ((getline l < f) > 0) print l; close(f) }
	/^## / { if (inv) add(); inv = ($0 == "## Validation") } { print } END { if (inv) add() }' "$psp" > "$tmp/ps-edit.md" && cat "$tmp/ps-edit.md" > "$psp"
cp "$psp" "$tmp/ps-before.md"
pstep close beta
expect "plan-step precondition: close when the phase's latest verdict is REQUEST_CHANGES" 1
psmsg "close after a later REQUEST_CHANGES" "precondition: the latest Validation entry for phase beta is 'REQUEST_CHANGES'"
psunchanged "close after a later REQUEST_CHANGES" "$tmp/ps-before.md"

psrepo
pschecked --blockers "1. open thing"
cp "$psp" "$tmp/ps-before.md"
pstep close beta
expect "plan-step precondition: close while Current State blockers is not none" 1
psmsg "close with an open blocker" "blockers is '1. open thing', close needs none"
psunchanged "close with an open blocker" "$tmp/ps-before.md"

# a slug that is a prefix of another: beta2 comes first and stays as it is
# shellcheck disable=SC2016 # literal backticks
psvariant '/^- phase_slug: .beta.$/ { print "- phase_slug: `beta2`"; print "  status: done"; print "  - goal: R1 | depends_on: none" } {print}'
pstep start beta
expect "plan-step start: beta next to the prefix-sharing beta2" 0
case "$out" in *"phase beta2: done"*"phase beta: in-progress"*) ok "plan-step start leaves beta2 alone" ;; *) bad "plan-step prefix slug output: $out" ;; esac

# the stamp is UTC whatever TZ says (a POSIX TZ string, no tzdata needed)
psrepo
psu1=$(date -u +%Y-%m-%dT%H)
# shellcheck disable=SC2016 # expanded by the inner bash
run env TZ=PST-14 bash -c 'd=$1; shift; cd "$d" && exec bash "$@"' _ "$tmp/ps" "$step" start beta
psu2=$(date -u +%Y-%m-%dT%H)
expect "plan-step start under TZ=PST-14" 0
psstamp=$(pslast | cut -c3-15)
if [ "$psstamp" = "$psu1" ] || [ "$psstamp" = "$psu2" ]; then ok "plan-step stamps in UTC under TZ=PST-14"; else bad "plan-step stamp $psstamp is not the UTC hour $psu1"; fi

# a gate entry with CRLF and trailing blanks is normalized, then read back
psrepo
pstep start beta
pstep "done" beta --entry "$tmp/ps-done.txt"
awk '{ printf "%s  \r\n", $0 }' "$psfx/gate-approved.md" > "$tmp/ps-crlf.md"
pstep gate beta --entry "$tmp/ps-crlf.md" --blockers none
expect "plan-step gate: an entry with CRLF and trailing blanks" 0
if pssec "$psp" "## Validation" | grep -q '[[:space:]]$'; then bad "plan-step gate wrote a CR or trailing blank"; else ok "plan-step gate strips CRs and trailing blanks from the entry"; fi
if psvtail | grep -q "^- $tsre — phase \`beta\` — verdict: APPROVED — mode: gate\$"; then ok "plan-step gate writes the normalized first line"; else bad "plan-step gate CRLF first line: $(psvtail)"; fi

# a read-only plan is refused with its cause
if [ "$(id -u)" -ne 0 ]; then
	psrepo
	chmod a-w "$psp"
	pstep start beta
	expect "plan-step precondition: a read-only plan" 1
	psmsg "read-only plan" "is not writable"
	psunchanged "read-only plan" "$psfx/plan.md"
	chmod u+w "$psp"
fi

# fault injection: an awk that corrupts only the rewrite pass. The read-back must
# catch a changed Validation tail and a lost line outside the owned ones.
mkdir -p "$tmp/psawk"
cat > "$tmp/psawk/awk" <<'EOF'
#!/bin/sh
for a in "$@"; do
	case "$a" in *'ENVIRON["VALE"]'*)
		case "$PSAWK" in
			corrupt) "$PSAWK_REAL" "$@" | sed 's/stubmarker/stubmarkeX/' ;;
			drop) "$PSAWK_REAL" "$@" | sed '$d' ;;
		esac
		exit ;;
	esac
done
exec "$PSAWK_REAL" "$@"
EOF
chmod +x "$tmp/psawk/awk"
psawk() { # <mode> <plan-step args...>
	local m=$1; shift
	# shellcheck disable=SC2016 # expanded by the inner bash
	run env PATH="$tmp/psawk:$PATH" PSAWK="$m" PSAWK_REAL="$(command -v awk)" \
		bash -c 'd=$1; shift; cd "$d" && exec bash "$@"' _ "$tmp/ps" "$step" "$@"
}
psrepo
pstep start beta
pstep "done" beta --entry "$tmp/ps-done.txt"
{ cat "$psfx/gate-approved.md"; printf '%s\n' '  - note: stubmarker'; } > "$tmp/ps-mark.md"
cp "$psp" "$tmp/ps-before.md"
psawk corrupt gate beta --entry "$tmp/ps-mark.md"
expect "plan-step read-back: a Validation tail that differs from the entry written" 1
psmsg "Validation tail mismatch" "read-back: the ## Validation tail is not the entry written"
psunchanged "Validation tail mismatch" "$tmp/ps-before.md"
cat "$tmp/ps-before.md" > "$psp"
psawk drop gate beta --entry "$tmp/ps-mark.md"
expect "plan-step read-back: a line lost outside the owned ones" 1
psmsg "lost line" "lines, expected"
psunchanged "lost line" "$tmp/ps-before.md"

# a blocker left by REQUEST_CHANGES does not strand the checked phase: close
# --blockers none clears it, close alone or with another value still refuses
psrepo
pstep start beta
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-request-changes.md" --blockers "1. write b.txt"
pstep gate beta --entry "$psfx/gate-approved.md"
expect "plan-step setup: beta checked with the old blocker still on the line" 0
cp "$psp" "$tmp/ps-before.md"
pstep close beta
expect "plan-step precondition: close without --blockers on an old blocker" 1
psmsg "close on an old blocker" "pass --blockers none once the blocker is resolved"
psunchanged "close on an old blocker" "$tmp/ps-before.md"
pstep close beta --blockers "still open"
expect "plan-step precondition: close --blockers with a value that is not none" 1
psunchanged "close --blockers still open" "$tmp/ps-before.md"
pstep close beta --blockers none
expect "plan-step close --blockers none: clears the old blocker and closes" 0
case "$out" in *"- lifecycle_status: done"*"- blockers: none"*"phase beta: done"*) ok "plan-step close --blockers none leaves beta done and blockers none" ;; *) bad "plan-step close --blockers none output: $out" ;; esac
# fix round 3, request 1: a phase parked at checked while an earlier one is
# open is not stranded (gamma independent of beta: work-full step 1 lets it
# start out of order; handoff step 5 keeps it checked until beta is done)
psvariant "$psindep"
: > "$tmp/ps/.monows/plans/active/empty.md" # an empty plan file is not an active plan
pstep start gamma
pstep "done" gamma --entry "$tmp/ps-done.txt"
pstep gate gamma --entry "$tmp/ps-gamma.md" --blockers none
expect "plan-step setup: gamma checked before beta started" 0
cp "$psp" "$tmp/ps-before.md"
pstep close gamma
expect "plan-step precondition: close gamma while beta is not done" 1
psunchanged "close gamma while beta is not done" "$tmp/ps-before.md"
pstep start beta
expect "plan-step start: beta while gamma is checked" 0
case "$out" in *"- active_phase: beta"*"phase beta: in-progress"*"phase gamma: checked"*) ok "plan-step start beta keeps gamma checked" ;; *) bad "plan-step start beta next to a checked gamma: $out" ;; esac
cp "$psp" "$tmp/ps-before.md"
pstep close gamma
expect "plan-step precondition: close the parked gamma while beta is in-progress" 1
psunchanged "close the parked gamma while beta is in-progress" "$tmp/ps-before.md"
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-approved.md"
pstep close beta
expect "plan-step close: beta while gamma is parked at checked" 0
pstep close gamma
expect "plan-step close: the parked gamma once beta is done" 0
case "$out" in *"- active_phase: beta"*"- lifecycle_status: done"*"phase beta: done"*"phase gamma: done"*"active_plans: 1"*) ok "plan-step ends with beta and gamma done and one active plan" ;; *) bad "plan-step parked close output: $out" ;; esac

# fix round 4: a close on a phase Current State does not name changes only that
# phase's status line. The judge's sequence: beta checked, gamma started and
# gated, close beta (Current State stays on gamma), close gamma
psvariant "$psindep"
pstep start beta
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-approved.md" --blockers none
pstep start gamma
pstep "done" gamma --entry "$tmp/ps-done.txt"
pstep gate gamma --entry "$tmp/ps-gamma.md"
expect "plan-step setup: beta checked, then gamma started and gated" 0
pstep close beta
expect "plan-step close: beta while Current State names a checked gamma" 0
case "$out" in *"- active_phase: gamma"*"- lifecycle_status: checked"*"phase beta: done"*"phase gamma: checked"*) ok "plan-step close beta leaves Current State on gamma" ;; *) bad "plan-step close beta next to a checked gamma: $out" ;; esac
pstep close gamma
expect "plan-step close: gamma after beta closed" 0
case "$out" in *"- active_phase: gamma"*"- lifecycle_status: done"*"phase beta: done"*"phase gamma: done"*) ok "plan-step judge's sequence ends with beta and gamma done" ;; *) bad "plan-step judge's sequence output: $out" ;; esac
# three independent phases gated in order, then closed in order
# shellcheck disable=SC2016 # literal backticks
psthree='/^- phase_slug: .gamma.$/ {g = 1} g && /depends_on:/ {sub(/depends_on: .*/, "depends_on: none")} {print} g && /^  - proof:/ {print "- phase_slug: `delta`"; print "  status: planned"; print "  - goal: R1 | depends_on: none"; print "  - proof: unit `test -d .`"; g = 0}'
psvariant "$psthree"
# shellcheck disable=SC2016 # literal backticks
sed 's/phase .beta./phase `delta`/' "$psfx/gate-approved.md" > "$tmp/ps-delta.md"
for p in beta gamma delta; do
	pstep start "$p"
	pstep "done" "$p" --entry "$tmp/ps-done.txt"
	case $p in beta) g="$psfx/gate-approved.md" ;; *) g="$tmp/ps-$p.md" ;; esac
	pstep gate "$p" --entry "$g" --blockers none
	expect "plan-step setup: $p gated in order" 0
done
for p in beta gamma delta; do
	pstep close "$p"
	expect "plan-step close: $p, three phases closed in order" 0
done
case "$out" in *"- active_phase: delta"*"- lifecycle_status: done"*"phase beta: done"*"phase gamma: done"*"phase delta: done"*) ok "plan-step three phases end done" ;; *) bad "plan-step three phases output: $out" ;; esac
# the state walk: from every state two independent phases reach, all done stays reachable
if command -v python3 >/dev/null 2>&1; then
	run python3 -I "$psfx/walk.py" "$step" 2
	expect "plan-step walk: every reachable state of two independent phases can still reach all done" 0
else
	echo "skip: plan-step walk (python3 not found)"
fi

psvariant "$psindep"
pstep start gamma
cp "$psp" "$tmp/ps-before.md"
pstep start beta
expect "plan-step precondition: start beta while gamma is in-progress" 1
psmsg "start beta while gamma is in-progress" "another phase is open: gamma(in-progress)"
psunchanged "start beta while gamma is in-progress" "$tmp/ps-before.md"

# request 2: the Current State half of the done, gate and close rules, on a plan
# skewed by hand (pscs <field> <value> rewrites one Current State line)
pscs() { awk -v f="$1" -v v="$2" '/^## /{cs=($0=="## Current State and Next Action")} cs && index($0, "- " f ":") == 1 {$0 = "- " f ": " v} {print}' "$psp" > "$tmp/ps-edit.md" && cat "$tmp/ps-edit.md" > "$psp"; }
psskew() { # <label> <field> <value> <plan-step args...>: skew, run, expect 1 and no change
	local label=$1 f=$2 v=$3; shift 3
	cp "$psp" "$tmp/ps-ok.md"
	pscs "$f" "$v"
	cp "$psp" "$tmp/ps-before.md"
	pstep "$@"
	expect "plan-step precondition: $label" 1
	psmsg "$label" "Current State $f is '$v'"
	psunchanged "$label" "$tmp/ps-before.md"
	cat "$tmp/ps-ok.md" > "$psp"
}
psrepo
pstep start beta
psskew "done with lifecycle_status checked" lifecycle_status checked "done" beta --entry "$tmp/ps-done.txt"
psskew "done with active_phase gamma" active_phase gamma "done" beta --entry "$tmp/ps-done.txt"
psskew "gate with lifecycle_status checked" lifecycle_status checked gate beta --entry "$psfx/gate-approved.md"
psskew "gate with active_phase gamma" active_phase gamma gate beta --entry "$psfx/gate-approved.md"
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-approved.md" --blockers none
expect "plan-step setup: beta checked for the close skews" 0
psskew "close with lifecycle_status in-progress" lifecycle_status in-progress close beta
psskew "close with active_phase gamma, lifecycle_status checked" active_phase gamma close beta
pscs lifecycle_status "done"
psskew "close with active_phase gamma (planned), lifecycle_status done" active_phase gamma close beta
# the parked branch still refuses a Current State that disagrees with the phase it names
psvariant "$psindep"
pstep start beta
pstep "done" beta --entry "$tmp/ps-done.txt"
pstep gate beta --entry "$psfx/gate-approved.md" --blockers none
pstep start gamma
pscs lifecycle_status checked
cp "$psp" "$tmp/ps-before.md"
pstep close beta
expect "plan-step precondition: close beta while Current State names gamma (in-progress) as checked" 1
psmsg "close with a skewed Current State on another phase" "Current State active_phase is 'gamma' (status 'in-progress') while lifecycle_status is 'checked'"
psunchanged "close with a skewed Current State on another phase" "$tmp/ps-before.md"

# request 3: fault injection for the Current State and Log read-backs
for f in blockers open-items next; do
	psrepo
	cp "$psp" "$tmp/ps-before.md"
	psawk corrupt start beta "--$f" stubmarker
	expect "plan-step read-back: a --$f line that differs from the value written" 1
	psmsg "--$f read-back" "read-back: "
	psunchanged "--$f read-back" "$tmp/ps-before.md"
done
psrepo
pstep start beta
cp "$psp" "$tmp/ps-before.md"
psawk corrupt "done" beta --entry - <<'EOF'
stubmarker
EOF
expect "plan-step read-back: a Log entry that differs from the one written" 1
psmsg "Log read-back" "read-back: the last ## Log entry is not the one written"
psunchanged "Log read-back" "$tmp/ps-before.md"

# request 4: each usage rule exits 2 with its own message and writes nothing
psrepo
# shellcheck disable=SC2016 # literal backticks
printf '%s\n' '- phase `beta` — verdict: APPROVED — mode: gate' 'unindented' > "$tmp/ps-unind.md"
psusage() { # <message> <plan-step args...>
	local m=$1; shift
	pstep "$@"
	expect "plan-step usage: $m" 2
	psmsg "usage $m" "$m"
}
psusage "--blockers is empty" start beta --blockers ""
psusage "--open-items is empty" start beta --open-items ""
psusage "--next is empty" start beta --next ""
psusage "--task is for done only" start beta --task T1
psusage "bad task id" "done" beta --task a/b --entry "$tmp/ps-done.txt"
psusage "close takes no --entry" close beta --entry "$tmp/ps-done.txt"
psusage "must be indented and non-blank" gate beta --entry "$tmp/ps-unind.md"
psnl='a
b'
psusage "--blockers must be one line" start beta --blockers "$psnl"
psusage "--open-items must be one line" start beta --open-items "$psnl"
psusage "--next must be one line" start beta --next "$psnl"
printf '%s\n' 'first line' 'second line' > "$tmp/ps-two.txt"
psusage "the start entry must be one line" start beta --entry "$tmp/ps-two.txt"
psunchanged "usage rules" "$psfx/plan.md"
pstep start beta
cp "$psp" "$tmp/ps-before.md"
psusage "the done entry must be one line" "done" beta --entry "$tmp/ps-two.txt"
psunchanged "the done entry one-line rule" "$tmp/ps-before.md"

# plan-step.ts: the same fixture suite through bun (the TypeScript port of plan-step.sh).
# Skipped only when bun is not installed; CI installs it (skills-ci skill-scripts job).
if command -v bun >/dev/null 2>&1; then
	tst="$root/skills/stages/work/scripts/plan-step.ts"
	pstep2() { run bash -c 'd=$1; shift; cd "$d" && exec bun "$@"' _ "$tmp/ps" "$tst" "$@"; }

	# usage errors exit 2 and write nothing
	psrepo
	psbad=""
	for a in "" "start" "bogus beta" "start be/ta" "done beta" "gate beta" "start beta --bogus" "close beta --entry x" "start beta a.md b.md"; do
		# shellcheck disable=SC2086
		pstep2 $a
		[ "$rc" -eq 2 ] || psbad="$psbad [$a]=$rc"
	done
	pstep2 gate beta --entry "$psfx/gate-request-changes.md"
	[ "$rc" -eq 2 ] || psbad="$psbad [gate REQUEST_CHANGES without --blockers]=$rc"
	# shellcheck disable=SC2016 # literal backticks
	printf '%s\n' '- phase `gamma` — verdict: APPROVED — mode: gate' > "$tmp/ps-wrong.md"
	pstep2 gate beta --entry "$tmp/ps-wrong.md"
	[ "$rc" -eq 2 ] || psbad="$psbad [gate entry for another phase]=$rc"
	cmp -s "$psfx/plan.md" "$psp" || psbad="$psbad plan-changed"
	out="usage cases not exiting 2:$psbad"
	if [ -z "$psbad" ]; then rc=2; else rc=1; fi
	expect "plan-step.ts usage: a bad call exits 2 and writes nothing" 2

	# a failed precondition
	pstep2 start gamma
	expect "plan-step.ts precondition: start gamma before its depends_on beta is done" 1
	case "$out" in *"depends_on phase beta"*"- active_phase: alpha"*"phase beta: planned"*"phase gamma: planned"*) ok "plan-step.ts precondition prints the reason, Current State and phase statuses" ;; *) bad "plan-step.ts precondition output: $out" ;; esac
	if cmp -s "$psfx/plan.md" "$psp"; then ok "plan-step.ts precondition leaves the plan unchanged"; else bad "plan-step.ts precondition changed the plan"; fi

	# a read-back mismatch
	grep -v '^- lifecycle_status:' "$psfx/plan.md" > "$psp"
	cp "$psp" "$tmp/ps-before.md"
	pstep2 start beta
	expect "plan-step.ts read-back: a mismatch exits 1 (no lifecycle_status line to write)" 1
	case "$out" in *"read-back"*"lifecycle_status"*"- active_phase: alpha"*"phase beta: planned"*) ok "plan-step.ts read-back mismatch prints the mismatch, Current State and phase statuses" ;; *) bad "plan-step.ts read-back output: $out" ;; esac
	if cmp -s "$tmp/ps-before.md" "$psp"; then ok "plan-step.ts read-back mismatch leaves the plan unchanged"; else bad "plan-step.ts read-back mismatch changed the plan"; fi
	psleft=""; for f in "$tmp/ps/.monows/plans/active"/.plan-step.*; do [ -e "$f" ] && psleft=$f; done
	if [ -n "$psleft" ]; then bad "plan-step.ts left a temp file behind: $psleft"; else ok "plan-step.ts leaves no temp file behind"; fi

	# start, done, gate (REQUEST_CHANGES, then APPROVED), close on one plan
	psrepo
	pstep2 start beta --next "write b.txt, then log task T1"
	expect "plan-step.ts start: beta planned to in-progress" 0
	case "$out" in *"- active_phase: beta"*"- lifecycle_status: in-progress"*"- exact_next_action: write b.txt, then log task T1"*"phase alpha: done"*"phase beta: in-progress"*"phase gamma: planned"*) ok "plan-step.ts start prints Current State and phase statuses" ;; *) bad "plan-step.ts start output: $out" ;; esac
	if pslast | grep -q "^- $tsre — beta — start — phase beta started\$"; then ok "plan-step.ts start appends one start entry"; else bad "plan-step.ts start entry: $(pslast)"; fi

	printf '%s\n' 'check `test -d .` rc=0; surfaces: b.txt' > "$tmp/ps-done.txt"
	pstep2 "done" beta --task T1 --entry "$tmp/ps-done.txt" --open-items "b.txt has no test"
	expect "plan-step.ts done: a task done entry, status unchanged" 0
	case "$out" in *"- lifecycle_status: in-progress"*"- open_items: b.txt has no test"*"phase beta: in-progress"*) ok "plan-step.ts done keeps beta in-progress" ;; *) bad "plan-step.ts done output: $out" ;; esac
	if pslast | grep -q "^- $tsre — beta/T1 — done — check \`test -d \.\` rc=0; surfaces: b.txt\$"; then ok "plan-step.ts done appends the caller's text"; else bad "plan-step.ts done entry: $(pslast)"; fi

	pstep2 gate beta --entry "$psfx/gate-request-changes.md" --blockers "1. write b.txt"
	expect "plan-step.ts gate REQUEST_CHANGES: beta stays in-progress" 0
	case "$out" in *"- lifecycle_status: in-progress"*"- blockers: 1. write b.txt"*"phase beta: in-progress"*) ok "plan-step.ts gate REQUEST_CHANGES records the blockers" ;; *) bad "plan-step.ts gate REQUEST_CHANGES output: $out" ;; esac
	if psvtail | grep -q "^- $tsre — phase \`beta\` — verdict: REQUEST_CHANGES — mode: gate\$"; then ok "plan-step.ts gate stamps the first line of the entry"; else bad "plan-step.ts gate first line: $(psvtail)"; fi

	run bash -c 'd=$1; shift; cd "$d" && exec bun "$@" < "$0"' "$psfx/gate-approved.md" "$tmp/ps" "$tst" gate beta --entry - --blockers none --next "close phase beta"
	expect "plan-step.ts gate APPROVED: beta in-progress to checked" 0
	case "$out" in *"- lifecycle_status: checked"*"- blockers: none"*"phase beta: checked"*) ok "plan-step.ts gate APPROVED prints beta checked" ;; *) bad "plan-step.ts gate APPROVED output: $out" ;; esac

	pstep2 close beta --next "start phase gamma"
	expect "plan-step.ts close: beta checked to done" 0
	case "$out" in *"- lifecycle_status: done"*"- exact_next_action: start phase gamma"*"phase beta: done"*"phase gamma: planned"*"active_plans: 1"*) ok "plan-step.ts close prints Current State, statuses and the active plan count" ;; *) bad "plan-step.ts close output: $out" ;; esac

	# the diff: nothing moved outside the lines the transitions own
	psok=1
	[ "$(psrest "$psfx/plan.md")" = "$(psrest "$psp")" ] || { psok=0; bad "plan-step.ts diff: a line outside the owned sections changed"; }
	for h in "## Log" "## Validation"; do
		b=$(pssec "$psfx/plan.md" "$h"); a=$(pssec "$psp" "$h")
		case "$a" in "$b"*) ;; *) psok=0; bad "plan-step.ts diff: $h is not the old section plus appends" ;; esac
	done
	[ "$(pssec "$psfx/plan.md" "## Log" | grep -c '^- ')" -eq $(( $(pssec "$psp" "## Log" | grep -c '^- ') - 2 )) ] || { psok=0; bad "plan-step.ts diff: ## Log did not gain exactly two entries"; }
	[ "$(pssec "$psfx/plan.md" "## Validation" | grep -c '^- ')" -eq $(( $(pssec "$psp" "## Validation" | grep -c '^- ') - 2 )) ] || { psok=0; bad "plan-step.ts diff: ## Validation did not gain exactly two entries"; }
	[ "$(csk "$psfx/plan.md")" = "$(csk "$psp")" ] || { psok=0; bad "plan-step.ts diff: Current State gained, lost or reordered a line"; }
	rc=$((1 - psok)); out="see the lines above"
	expect "plan-step.ts diff: no line changed outside the phase status line, Current State, and the Log and Validation appends" 0
else
	echo "  skip - plan-step.ts suite (bun not installed)"
fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
