#!/usr/bin/env bash
# plan-step.sh — make one plan transition per call and prove it by reading the plan back.
#
# Usage:
#   plan-step.sh <start|done|gate|close> <phase-slug> [options] [PLAN]
#
#   start   the phase must be planned (or in-progress, a resume), every
#           depends_on phase done and no other phase in-progress (a checked
#           one may wait for an earlier phase); sets the phase status: and
#           Current State (active_phase, lifecycle_status) to in-progress and
#           appends one start entry to ## Log.
#   done    the phase must be in-progress in both places; appends one done
#           entry to ## Log built from --task and --entry; changes no status.
#           The plan's first done needs a baseline: line above it.
#   gate    the phase must be in-progress in both places; appends the judge's
#           entry (--entry) to ## Validation with its first-line timestamp
#           from date -u. APPROVED or APPROVE_WITH_REQUESTS sets the phase and
#           lifecycle_status to checked; REQUEST_CHANGES keeps in-progress and
#           needs --blockers.
#   close   the phase must be checked, every earlier phase done, the phase's
#           latest Validation entry approving and Current State blockers none
#           (--blockers none clears an old blocker line; without it the line
#           must already be none). When Current State names the phase,
#           lifecycle_status must be checked and both become done. When it
#           names another phase (one that ran while this one waited at
#           checked), lifecycle_status must equal that phase's status and only
#           this phase's status: line changes. Appends nothing. Moving the plan
#           to completed/, the absorb entry and compaction stay manual.
#
# Options:
#   --entry FILE|-     entry text, from FILE or stdin (-). start: optional
#                      one-line text; done: required one-line text written
#                      after "<phase>[/<task>] — done — "; gate: required
#                      Validation entry, first line "- [<UTC> — ]phase
#                      `<slug>` — verdict: <VERDICT> — mode: ...", every
#                      further line indented; close: not accepted. CRs and
#                      trailing blanks are stripped from every line.
#   --task ID          done only: the task id, written as <phase>/<ID>.
#   --blockers TEXT    sets the Current State blockers: line
#   --open-items TEXT  sets the Current State open_items: line
#   --next TEXT        sets the Current State exact_next_action: line
#   PLAN               the plan file; without it, the one non-empty
#                      .monows/plans/active/*.md of the current repository.
#
# The script writes only the phase status: line, existing Current State
# lines, and one append to ## Log or ## Validation, through a temp file and
# one rename. It reads the result back and compares the phase status with
# Current State (gate and close: also with the Validation tail) and the line
# count with the original plus the append, before and after the rename. A
# plan that is not writable fails the precondition. Every run prints the ## Current State and Next Action
# block and one "phase <slug>: <status>" line per phase; close also prints
# "active_plans: N", the non-empty *.md files beside PLAN.
#
# Exit codes: 0 written and read back; 1 failed precondition or read-back
# mismatch (the state lines are printed, the plan is left as it was);
# 2 usage error (nothing written).

set -u
LC_ALL=C
export LC_ALL

usage() { sed -n '3,56p' "$0" | sed 's/^# \{0,1\}//'; }
die_usage() { echo "plan-step: $1" >&2; echo "run plan-step.sh --help for usage" >&2; exit 2; }
one_line() { case "$2" in *"
"*) die_usage "$1 must be one line" ;; esac; }

case "${1:-}" in
  start|done|gate|close) cmd=$1 ;;
  -h|--help) usage; exit 0 ;;
  "") die_usage "missing subcommand (start|done|gate|close)" ;;
  *) die_usage "unknown subcommand: $1" ;;
esac
shift
phase=${1:-}
case "$phase" in
  "") die_usage "missing phase slug" ;;
  -h|--help) usage; exit 0 ;;
  -*|*[!A-Za-z0-9._-]*) die_usage "bad phase slug: $phase" ;;
esac
shift

task="" entry_src="" plan="" set_b=0 set_o=0 set_n=0 val_b="" val_o="" val_n=""
while [ $# -gt 0 ]; do
  case "$1" in
    --task|--entry|--blockers|--open-items|--next)
      [ $# -ge 2 ] || die_usage "$1 needs a value"
      case "$1" in
        --task) task=$2 ;;
        --entry) entry_src=$2 ;;
        --blockers) set_b=1; val_b=$2 ;;
        --open-items) set_o=1; val_o=$2 ;;
        --next) set_n=1; val_n=$2 ;;
      esac
      shift 2 ;;
    -h|--help) usage; exit 0 ;;
    -?*) die_usage "unknown option: $1" ;;
    *) [ -z "$plan" ] || die_usage "more than one PLAN: $plan $1"; plan=$1; shift ;;
  esac
done

one_line --blockers "$val_b"; one_line --open-items "$val_o"; one_line --next "$val_n"
[ "$set_b" = 0 ] || [ -n "$val_b" ] || die_usage "--blockers is empty"
[ "$set_o" = 0 ] || [ -n "$val_o" ] || die_usage "--open-items is empty"
[ "$set_n" = 0 ] || [ -n "$val_n" ] || die_usage "--next is empty"
if [ -n "$task" ]; then
  [ "$cmd" = "done" ] || die_usage "--task is for done only"
  case "$task" in -*|*[!A-Za-z0-9._-]*) die_usage "bad task id: $task" ;; esac
fi
case "$cmd" in
  done|gate) [ -n "$entry_src" ] || die_usage "$cmd needs --entry FILE|-" ;;
  close) [ -z "$entry_src" ] || die_usage "close takes no --entry" ;;
esac

entry=""
if [ -n "$entry_src" ]; then
  if [ "$entry_src" = - ]; then
    entry=$(cat) || die_usage "cannot read the entry from stdin"
  else
    [ -f "$entry_src" ] || die_usage "no entry file: $entry_src"
    entry=$(cat "$entry_src") || die_usage "cannot read $entry_src"
  fi
  # strip CRs and trailing blanks from every line, then drop leading blank
  # lines; $(...) already dropped the trailing ones
  entry=$(printf '%s\n' "$entry" | sed 's/[[:space:]]*$//' | awk 'NF { on = 1 } on')
  [ -n "$entry" ] || die_usage "the entry is empty"
fi

ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
loge="" vale="" verdict="" parked=0
case "$cmd" in
  start)
    text=$entry
    [ -n "$text" ] || text="phase $phase started"
    one_line "the start entry" "$text"
    loge="- $ts — $phase — start — $text" ;;
  done)
    one_line "the done entry" "$entry"
    who=$phase; [ -z "$task" ] || who="$phase/$task"
    loge="- $ts — $who — done — $entry" ;;
  gate)
    first=$(printf '%s\n' "$entry" | head -1)
    rest=$(printf '%s\n' "$entry" | tail -n +2)
    case "$first" in "- "*) ;; *) die_usage "the Validation entry's first line must start with '- '" ;; esac
    if [ -n "$rest" ] && printf '%s\n' "$rest" | grep -qv '^[[:blank:]]\{1,\}[^[:space:]]'; then
      die_usage "every line after the entry's first must be indented and non-blank"
    fi
    # stamp the first line: replace a leading <UTC> or timestamp, else insert one
    body=$(printf '%s\n' "$first" | sed -e 's/^- //' \
      -e 's/^<UTC>[[:blank:]]*—[[:blank:]]*//' \
      -e 's/^`\{0,1\}[0-9]\{4\}-[0-9][0-9]-[0-9][0-9]T[^[:blank:]]*[[:blank:]]*—[[:blank:]]*//')
    first="- $ts — $body"
    ep=$(printf '%s\n' "$first" | tr -d '`' | awk 'match($0, /phase [^[:space:]]+/) { print substr($0, RSTART + 6, RLENGTH - 6) }')
    [ "$ep" = "$phase" ] || die_usage "the entry's first line names phase '$ep', not '$phase'"
    # shellcheck disable=SC2016 # the backticks are literal verdict quoting
    verdict=$(printf '%s\n' "$first" | grep -oE '`?verdict`?[[:blank:]]*[:`][[:blank:]]*`?(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)' \
      | grep -oE '(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)' | head -1)
    [ -n "$verdict" ] || die_usage "the entry's first line carries no verdict: APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES"
    [ "$verdict" != REQUEST_CHANGES ] || [ "$set_b" = 1 ] || die_usage "a REQUEST_CHANGES gate needs --blockers"
    vale=$first
    [ -z "$rest" ] || vale="$first
$rest" ;;
esac

# --- reading -------------------------------------------------------------------
# One record per line, tab-separated:
#   P <slug> <status> <depends_on, space-separated or ->  one per phase, in order
#   C <field> <value>                                     first Current State line per field
#   V <phase> <verdict>                                   one per Validation entry, in order
#   S <section>                                           each ## section present
#   B / D                                                 a baseline line before the first done / a done exists
#   L <line>                                              the last ## Log entry's first line
parse() {
  awk '
    function endphase() { if (slug != "") printf "P\t%s\t%s\t%s\n", slug, st, deps; slug = "" }
    function trim(s) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", s); return s }
    /^## / { endphase(); sec = substr($0, 4); printf "S\t%s\n", sec; next }
    sec == "Phases and Verification" {
      if ($0 ~ /^- phase_slug:/) {
        endphase(); s = $0; sub(/^- phase_slug:/, "", s); gsub(/`/, "", s)
        slug = trim(s); st = ""; deps = "-"; dseen = 0; next
      }
      if ($0 ~ /^- /) { endphase(); next }
      if (slug != "" && st == "" && $0 ~ /^[[:space:]]+status:/) { s = $0; sub(/^[[:space:]]+status:/, "", s); gsub(/`/, "", s); st = trim(s) }
      if (slug != "" && !dseen && (i = index($0, "depends_on:"))) {
        dseen = 1; s = substr($0, i + 11); k = index(s, "|"); if (k) s = substr(s, 1, k - 1)
        gsub(/[`,]/, " ", s); s = trim(s); gsub(/[[:space:]]+/, " ", s)
        deps = (s == "none" || s == "") ? "-" : s
      }
      next
    }
    sec == "Current State and Next Action" && /^- [a-z_]+:/ {
      f = $0; sub(/^- /, "", f); sub(/:.*/, "", f)
      v = $0; sub(/^- [a-z_]+:/, "", v)
      if (!(f in seen)) { seen[f] = 1; printf "C\t%s\t%s\n", f, trim(v) }
      next
    }
    sec == "Validation" && /^- / {
      l = $0; gsub(/`/, "", l); p = ""
      if (match(l, /phase [^[:space:]]+/)) p = substr(l, RSTART + 6, RLENGTH - 6)
      v = ""
      if (match($0, /`?verdict`?[[:blank:]]*[:`][[:blank:]]*`?(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)/)) {
        v = substr($0, RSTART, RLENGTH); sub(/.*[^A-Z_]/, "", v)
      }
      printf "V\t%s\t%s\n", p, v; next
    }
    sec == "Log" && /^- / {
      last = $0
      if (!done && $0 ~ /(^- [^[:space:]]+ | — )done([[:space:]:(]|$)/) { done = 1; print "D" }
      if (!done && !base && $0 ~ /baseline:[[:blank:]]*[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]+[[:blank:]].*rc=[0-9]+/) { base = 1; print "B" }
    }
    END { endphase(); if (last != "") printf "L\t%s\n", last }
  ' "$1"
}

rec=""
q_status() { printf '%s\n' "$rec" | awk -F '\t' -v s="$1" '$1 == "P" && $2 == s { print $3; exit }'; }
q_deps() { printf '%s\n' "$rec" | awk -F '\t' -v s="$1" '$1 == "P" && $2 == s { if ($4 != "-") print $4; exit }'; }
q_cs() { printf '%s\n' "$rec" | awk -F '\t' -v f="$1" '$1 == "C" && $2 == f { v = $3; gsub(/`/, "", v); print v; exit }'; }
q_cs_raw() { printf '%s\n' "$rec" | awk -F '\t' -v f="$1" '$1 == "C" && $2 == f { print $3; exit }'; }
q_has() { printf '%s\n' "$rec" | grep -qx "$1"; }
q_has_phase() { printf '%s\n' "$rec" | awk -F '\t' -v s="$1" '$1 == "P" && $2 == s { f = 1 } END { exit !f }'; }
q_latest_verdict() { printf '%s\n' "$rec" | awk -F '\t' -v s="$1" '$1 == "V" && $2 == s { v = $3 } END { print v }'; }
q_last_log() { printf '%s\n' "$rec" | awk '/^L\t/ { print substr($0, 3); exit }'; }
q_earlier_not_done() { printf '%s\n' "$rec" | awk -F '\t' -v s="$1" '$1 != "P" { next } $2 == s { exit } $3 != "done" { print $2 }'; }

# the last ## Validation entry, every line, trailing whitespace trimmed
last_validation() {
  awk '
    /^## / { inv = ($0 == "## Validation"); next }
    inv && /^- / { e = $0; next }
    inv && e != "" { e = e "\n" $0 }
    END { sub(/[[:space:]]+$/, "", e); print e }
  ' "$1"
}

show() { # <plan-file>
  awk '
    /^## / { on = ($0 == "## Current State and Next Action") }
    on { if ($0 ~ /^[[:space:]]*$/) { held = held $0 "\n"; next } printf "%s", held; held = ""; print }
  ' "$1"
  parse "$1" | awk -F '\t' '$1 == "P" { printf "phase %s: %s\n", $2, ($3 == "" ? "(no status)" : $3) }'
  if [ "$cmd" = close ]; then
    n=0
    for f in "$(dirname "$1")"/*.md; do [ -s "$f" ] && n=$((n + 1)); done
    echo "active_plans: $n"
  fi
}

fail() { # <message>; prints the state lines and exits 1
  echo "plan-step: $1" >&2
  if [ -n "$plan" ] && [ -f "$plan" ]; then show "$plan"; fi
  exit 1
}

# --- the plan ----------------------------------------------------------------
if [ -z "$plan" ]; then
  root=$(git rev-parse --show-toplevel 2>/dev/null) || fail "no PLAN given and not inside a git repository"
  n=0
  for f in "$root"/.monows/plans/active/*.md; do [ -s "$f" ] && { n=$((n + 1)); plan=$f; }; done
  [ "$n" -eq 1 ] || { plan=""; fail "expected one non-empty active plan, found $n; pass PLAN"; }
fi
if [ ! -f "$plan" ] || [ ! -r "$plan" ]; then p=$plan; plan=""; fail "no readable plan at $p"; fi
[ -w "$plan" ] || fail "precondition: the plan $plan is not writable (check its mode)"

rec=$(parse "$plan")
q_has_phase "$phase" || fail "precondition: no phase_slug '$phase' under ## Phases and Verification"
st=$(q_status "$phase")
life=$(q_cs lifecycle_status)
active=$(q_cs active_phase)
need_in_progress() {
  [ "$st" = in-progress ] || fail "precondition: phase $phase is '$st', $cmd needs in-progress"
  [ "$life" = in-progress ] || fail "precondition: Current State lifecycle_status is '$life', $cmd needs in-progress"
  [ "$active" = "$phase" ] || fail "precondition: Current State active_phase is '$active', not $phase"
}

case "$cmd" in
  start)
    case "$st" in planned|in-progress) ;; *) fail "precondition: phase $phase is '$st', start needs planned or in-progress" ;; esac
    others=$(printf '%s\n' "$rec" | awk -F '\t' -v s="$phase" '$1 == "P" && $2 != s && $3 == "in-progress" { printf "%s%s(%s)", sep, $2, $3; sep = " " }')
    [ -z "$others" ] || fail "precondition: another phase is open: $others; close it before starting $phase"
    for d in $(q_deps "$phase"); do
      ds=$(q_status "$d")
      [ "$ds" = "done" ] || fail "precondition: depends_on phase $d is '${ds:-missing}', not done"
    done
    q_has "S	Log" || fail "precondition: the plan has no ## Log section"
    exp_st=in-progress ;;
  done)
    need_in_progress
    q_has "S	Log" || fail "precondition: the plan has no ## Log section"
    if ! q_has D && ! q_has B; then
      fail "precondition: the plan's first done needs a baseline: <sha> <cmd> rc=<n> line above it in ## Log (BASELINE guard; scripts/workflow/baseline.sh)"
    fi
    exp_st=in-progress ;;
  gate)
    need_in_progress
    q_has "S	Validation" || fail "precondition: the plan has no ## Validation section"
    case "$verdict" in REQUEST_CHANGES) exp_st=in-progress ;; *) exp_st=checked ;; esac ;;
  close)
    [ "$st" = checked ] || fail "precondition: phase $phase is '$st', close needs checked"
    if [ "$active" = "$phase" ]; then
      [ "$life" = checked ] || fail "precondition: Current State lifecycle_status is '$life', close needs checked"
    else
      # Current State names another phase (work-full step 1 ran it while this one
      # waited at checked): close changes only this phase's status line, and
      # refuses a Current State that disagrees with the phase it names
      ast=$(q_status "$active")
      [ "$life" = "$ast" ] ||
        fail "precondition: Current State active_phase is '$active' (status '${ast:-none}') while lifecycle_status is '$life'; close refuses a skewed Current State"
      parked=1
    fi
    open=$(q_earlier_not_done "$phase" | tr '\n' ' ')
    [ -z "$open" ] || fail "precondition: earlier phases not done: $open"
    lv=$(q_latest_verdict "$phase")
    case "$lv" in APPROVED|APPROVE_WITH_REQUESTS) ;; *) fail "precondition: the latest Validation entry for phase $phase is '${lv:-none}', close needs APPROVED or APPROVE_WITH_REQUESTS" ;; esac
    # the blockers value close leaves in the plan: --blockers when given, else the line
    if [ "$set_b" = 1 ]; then bl=$val_b; else bl=$(q_cs blockers); fi
    [ "$bl" = none ] || fail "precondition: Current State blockers is '$bl', close needs none; pass --blockers none once the blocker is resolved"
    exp_st="done" ;;
esac

# --- writing -------------------------------------------------------------------
rewrite() { # <plan-file> -> stdout
  SLUG=$phase NEWST=$exp_st LOGE=$loge VALE=$vale \
  SET_blockers=$set_b CV_blockers=$val_b SET_open_items=$set_o CV_open_items=$val_o \
  SET_exact_next_action=$set_n CV_exact_next_action=$val_n \
  SET_active_phase=$((1 - parked)) CV_active_phase=$phase SET_lifecycle_status=$((1 - parked)) CV_lifecycle_status=$exp_st awk '
    function flush() {
      if (sec == "Log" && ENVIRON["LOGE"] != "") print ENVIRON["LOGE"]
      if (sec == "Validation" && ENVIRON["VALE"] != "") { print ""; print ENVIRON["VALE"] }
      printf "%s", held; held = ""
    }
    /^## / { if (app) flush(); sec = substr($0, 4); app = (sec == "Log" || sec == "Validation"); blk = 0; print; next }
    app { if ($0 ~ /^[[:space:]]*$/) { held = held $0 "\n"; next } printf "%s", held; held = ""; print; next }
    sec == "Phases and Verification" {
      if ($0 ~ /^- phase_slug:/) { s = $0; sub(/^- phase_slug:/, "", s); gsub(/[`[:space:]]/, "", s); blk = (s == ENVIRON["SLUG"]); stdone = 0 }
      else if ($0 ~ /^- /) blk = 0
      else if (blk && !stdone && $0 ~ /^[[:space:]]+status:/) {
        match($0, /^[[:space:]]+status:[[:blank:]]*/); print substr($0, 1, RLENGTH) ENVIRON["NEWST"]; stdone = 1; next
      }
    }
    sec == "Current State and Next Action" && /^- [a-z_]+:/ {
      f = $0; sub(/^- /, "", f); sub(/:.*/, "", f)
      if (ENVIRON["SET_" f] == 1 && !(f in wrote)) { wrote[f] = 1; print "- " f ": " ENVIRON["CV_" f]; next }
    }
    { print }
    END { if (app) flush() }
  ' "$1"
}

verify() { # <plan-file>; prints one line per mismatch, rc 1 on any
  local bad=0 got
  rec=$(parse "$1")
  got=$(q_status "$phase"); [ "$got" = "$exp_st" ] || { echo "read-back: phase $phase status is '$got', expected '$exp_st'"; bad=1; }
  if [ "$parked" = 1 ]; then # Current State keeps naming the other phase, and agrees with it
    got=$(q_cs active_phase); [ "$got" = "$active" ] || { echo "read-back: Current State active_phase is '$got', expected '$active'"; bad=1; }
    got=$(q_cs lifecycle_status); [ "$got" = "$(q_status "$active")" ] || { echo "read-back: Current State lifecycle_status is '$got', phase $active is '$(q_status "$active")'"; bad=1; }
  else
    got=$(q_cs lifecycle_status); [ "$got" = "$exp_st" ] || { echo "read-back: Current State lifecycle_status is '$got', phase $phase is '$exp_st'"; bad=1; }
    got=$(q_cs active_phase); [ "$got" = "$phase" ] || { echo "read-back: Current State active_phase is '$got', expected '$phase'"; bad=1; }
  fi
  [ "$set_b" = 0 ] || { got=$(q_cs_raw blockers); [ "$got" = "$val_b" ] || { echo "read-back: blockers is '$got'"; bad=1; }; }
  [ "$set_o" = 0 ] || { got=$(q_cs_raw open_items); [ "$got" = "$val_o" ] || { echo "read-back: open_items is '$got'"; bad=1; }; }
  [ "$set_n" = 0 ] || { got=$(q_cs_raw exact_next_action); [ "$got" = "$val_n" ] || { echo "read-back: exact_next_action is '$got'"; bad=1; }; }
  got=$(awk 'END { print NR }' "$1"); [ "$got" = "$exp_n" ] || { echo "read-back: the plan has $got lines, expected $exp_n (a line outside the owned ones was added or lost)"; bad=1; }
  if [ -n "$loge" ]; then got=$(q_last_log); [ "$got" = "$loge" ] || { echo "read-back: the last ## Log entry is not the one written"; bad=1; }; fi
  if [ "$cmd" = gate ]; then
    got=$(last_validation "$1"); [ "$got" = "$vale" ] || { echo "read-back: the ## Validation tail is not the entry written"; bad=1; }
    got=$(q_latest_verdict "$phase")
    case "$got:$exp_st" in APPROVED:checked|APPROVE_WITH_REQUESTS:checked|REQUEST_CHANGES:in-progress) ;;
      *) echo "read-back: the Validation tail reads '$got' while phase $phase is '$exp_st'"; bad=1 ;; esac
  fi
  if [ "$cmd" = close ]; then
    got=$(q_latest_verdict "$phase")
    case "$got" in APPROVED|APPROVE_WITH_REQUESTS) ;; *) echo "read-back: the Validation tail for phase $phase reads '$got' while it is done"; bad=1 ;; esac
  fi
  return $bad
}

# the line count the write must produce: the original plus the one append
exp_n=$(awk 'END { print NR }' "$plan")
[ -z "$loge" ] || exp_n=$((exp_n + 1))
[ -z "$vale" ] || exp_n=$((exp_n + 1 + $(printf '%s\n' "$vale" | awk 'END { print NR }')))
tmp=$(mktemp "$(dirname "$plan")/.plan-step.XXXXXX") || fail "cannot create a temp file beside $plan"
trap 'rm -f "$tmp"' EXIT
if ! { cp -p "$plan" "$tmp" && rewrite "$plan" > "$tmp"; }; then fail "cannot write the temp file $tmp"; fi
if ! mism=$(verify "$tmp"); then
  printf '%s\n' "$mism" | sed 's/^/plan-step: /' >&2
  fail "read-back mismatch: the plan was left as it was"
fi
mv -f "$tmp" "$plan" || fail "cannot rename $tmp onto $plan"
if ! mism=$(verify "$plan"); then
  printf '%s\n' "$mism" | sed 's/^/plan-step: /' >&2
  fail "read-back mismatch after the rename"
fi
show "$plan"
