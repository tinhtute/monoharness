#!/usr/bin/env bash
# Fixture tests for scripts/plan-turns.py over hand-made transcripts.
# Run: bash scripts/ci/test-plan-turns.sh
# Needs only bash (3.2 or later) and python3 with its standard library; no network.
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
script="$here/scripts/plan-turns.py"
fx="$here/scripts/ci/fixtures/plan-turns"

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
has() { # <name> <exact line>
	if printf '%s\n' "$out" | grep -qxF -- "$2"; then ok "$1"; else bad "$1: no line '$2' in: $out"; fi
}
block() { # <phase>: that phase's lines, from its header to the next phase or plan line
	printf '%s\n' "$out" | awk -v p="phase $1:" 'index($0, p) == 1 { on = 1; print; next } /^(phase|plan) / { on = 0 } on'
}
in_phase() { # <name> <phase> <exact line>
	if block "$2" | grep -qxF -- "$3"; then ok "$1"; else bad "$1: no line '$3' in phase $2 of: $out"; fi
}
lacks_in_phase() { # <name> <phase> <substring>
	case "$(block "$2")" in *"$3"*) bad "$1: found '$3' in phase $2 of: $out" ;; *) ok "$1" ;; esac
}
lacks() { # <name> <substring>
	case "$out" in *"$2"*) bad "$1: found '$2' in: $out" ;; *) ok "$1" ;; esac
}

run python3 -I "$script" "$fx/plan.md" "$fx/transcripts"
expect "fixture run" 0

# Windows: alpha opens at its start entry although a decision entry names it earlier;
# beta has no start entry and opens at the first entry that names it.
has "window from a start entry, past an earlier decision entry" \
	"phase alpha: window 2026-01-10T10:00:00Z to 2026-01-10T11:00:00Z, from its start entry, verdict APPROVE"
has "window from the first entry that names the phase" \
	"phase beta: window 2026-01-10T12:00:00Z to 2026-01-10T13:00:00Z, from the first entry that names it, verdict REQUEST_CHANGES"
has "no window: no verdict yet" "phase gamma: no window: no verdict yet"
has "no window: no Log entry names it" "phase delta: no window: no Log entry names it"

# Main and sub-agent turns apart. alpha leaves out: the turn between the decision and the
# start entry (same session, before the window), an Edit and a grep that only mention
# plan-step.sh, another plan's path, and a turn between the windows; one message split over
# two records counts once; a path that ends a sentence still names the plan.
in_phase "alpha main and sub-agent turns apart" alpha "  plan turns: main 4, sub-agent 2"
in_phase "beta main and sub-agent turns apart" beta "  plan turns: main 3, sub-agent 1"

# The three ways a turn counts. In beta, a script's late call after a Poll-only turn belongs
# to the REPL turn that started the script, which already counts, not to the Poll turn.
in_phase "alpha: outer call and plan script" alpha "  counted by: outer call 4, Code Mode script 0, plan script 2"
in_phase "beta: call inside a Code Mode script (repl_ and toolu_cc_ ids)" beta "  counted by: outer call 1, Code Mode script 2, plan script 1"

# Entries the plan gained inside the window, an entry for no phase included.
in_phase "alpha entries" alpha "  entries: 3 (Log 2, Validation 1), plan turns per entry 2.00"
in_phase "beta entries" beta "  entries: 4 (Log 3, Validation 1), plan turns per entry 1.00"

# Code Mode per session: Poll is left out of the ratio, inner records never count.
in_phase "alpha session row, Code Mode off" alpha "  session 1: 2026-01-10 claude 2.1.0, Code Mode off: main 4, sub-agent 2"
in_phase "alpha sub-agent row, Code Mode off" alpha "    sub-agent 1: Code Mode off: 2"
in_phase "beta session row, Code Mode on" beta "  session 1: 2026-01-10 claude 2.2.0, Code Mode on: main 3, sub-agent 1"
in_phase "beta sub-agent row, Code Mode on" beta "    sub-agent 1: Code Mode on: 1"

# A plan script run in a session family that never names the plan does not count.
lacks_in_phase "no other session family in alpha" alpha "session 2:"
lacks_in_phase "no other session family in beta" beta "session 2:"

# beta has a second, later verdict, and a plan turn and an entry after the first one:
# the window closes at the first verdict, so none of them shows in beta's row.
in_phase "beta closes at its first verdict, not its last" beta \
	"phase beta: window 2026-01-10T12:00:00Z to 2026-01-10T13:00:00Z, from the first entry that names it, verdict REQUEST_CHANGES"

# epsilon, session 1: a plan script inside quotes, a here-string or a heredoc read by cat is a
# mention; a run after an unquoted ';' glued to a word, after a newline, inside "$( )",
# in bash -c '...', in a heredoc read by bash, after a comment holding a quote, after a
# case pattern, after if, !, do or {, behind timeout with its flags and duration, nohup or
# sudo, and on the line after $(( << )) (a shift, not a heredoc) counts; bash -n (a syntax
# check) and a ( inside double quotes (no subshell) are mentions. A path that goes on past .md
# (plan.md.bak) does not name the plan. The close stamp is written to the minute and covers
# a turn 30 s into that minute.
# Session 2: a replayed in-script call at the head of the file is dropped, not credited to
# the next REPL turn; one in-script call is marked only by isVirtual, one only by its repl_
# id; outer calls are exactly half REPL, so Code Mode is off; the same message id in its
# sub-agent file counts once. Session 3: a main session of REPL calls only that never names
# the plan still gets its Code Mode label.
has "epsilon window, closed by a minute-precision stamp" \
	"phase epsilon: window 2026-01-11T10:00:00Z to 2026-01-11T11:00:00Z, from its start entry, verdict APPROVE"
in_phase "epsilon main and sub-agent turns apart" epsilon "  plan turns: main 16, sub-agent 1"
in_phase "epsilon: a plan-script run counts, a mention does not" epsilon \
	"  counted by: outer call 4, Code Mode script 1, plan script 12"
in_phase "epsilon entries" epsilon "  entries: 3 (Log 2, Validation 1), plan turns per entry 5.67"
in_phase "epsilon session 1: runs, not mentions, and the whole close minute" epsilon \
	"  session 1: 2026-01-11 claude 2.3.0, Code Mode off: main 14, sub-agent 0"
in_phase "epsilon session 2: replay dropped, both virtual marks, half is off, one id once" epsilon \
	"  session 2: 2026-01-11 claude 2.4.0, Code Mode off: main 2, sub-agent 0"
in_phase "epsilon session 3: REPL-only main that never names the plan is Code Mode on" epsilon \
	"  session 3: 2026-01-11 claude 2.5.0, Code Mode on: main 0, sub-agent 1"
in_phase "epsilon session 3 sub-agent row" epsilon "    sub-agent 1: Code Mode off: 1"
lacks_in_phase "epsilon: the copied message id adds no sub-agent row to session 2" epsilon "session 4:"
has "no window: first verdict before the window opens" \
	"phase zeta: no window: its first verdict comes before its window opens"

# Run or mention, one shell command at a time (commands.jsonl): each case is checked on its own,
# so a missed run and a false run cannot cancel out in a phase total.
cases=$(python3 -I -B - "$script" "$fx/commands.jsonl" <<'PY'
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("plan_turns", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
with open(sys.argv[2], encoding="utf-8") as fh:
    rows = [json.loads(line) for line in fh if line.strip()]
if len(rows) < 20:
    print("FAIL\tcommands.jsonl holds %d cases, want 20 or more" % len(rows))
for case in rows:
    got = mod.runs_plan_script(case["command"])
    word = "run" if case["runs"] else "mention"
    status = "ok" if got == case["runs"] else "FAIL"
    print("%s\t%s: %s" % (status, word, case["why"]))
PY
) || cases="FAIL	command cases did not run"
while IFS='	' read -r status name; do
	[ -n "$status" ] || continue
	if [ "$status" = ok ]; then ok "$name"; else bad "$name"; fi
done <<EOF
$cases
EOF

# No session id, transcript file name or project directory in the output.
leak=""
for id in fx-session- agent-fx- fx-session-alpha fx-session-beta fx-session-gamma agent-fx-scout agent-fx-worker \
	-home-fixture-repo -home-fixture-other fx-msg- fx-virt- toolu_fx repl_fx toolu_cc_fx; do
	case "$out" in *"$id"*) leak="$leak $id" ;; esac
done
if [ -z "$leak" ]; then ok "no session id in the output"; else bad "output names:$leak"; fi

# Default transcripts directory absent: exit 0 and name the reason.
mkdir -p "$tmp/home"
run env HOME="$tmp/home" python3 -I "$script" "$fx/plan.md"
expect "default transcripts directory absent" 0
case "$out" in *"does not exist"*) ok "absent directory names the reason" ;; *) bad "absent directory reason: $out" ;; esac
has "absent default named as written" "plan plan: no transcripts: ~/.claude/projects does not exist"
lacks "absent default prints no home path" "$tmp/home"

# Usage errors.
run python3 -I "$script"
expect "usage: no plan" 2
run python3 -I "$script" "$tmp/missing.md"
expect "usage: plan not found" 2
run python3 -I "$script" "$fx/plan.md" "$fx/transcripts" extra
expect "usage: too many arguments" 2
run python3 -I "$script" "$fx/plan.md" "$tmp/no-such-dir"
expect "usage: given transcripts directory not found" 2

echo "plan-turns: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
