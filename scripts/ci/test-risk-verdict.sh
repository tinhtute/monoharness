#!/usr/bin/env bash
# Fixture tests for scripts/ci/risk-verdict.sh (issue #213): each case builds a
# throwaway repository with a base and a change commit, writes a PR body, and
# asserts on the gate's exit code.
set -euo pipefail
# Run from inside a Git hook, the caller's GIT_* would steer fixture repos.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATE="$HERE/risk-verdict.sh"
FACTS="$HERE/../../skills/stages/check/scripts/risk-facts.sh"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }

PASSED=0
FAILED=0
REPO=""

g() {
  git -C "$REPO" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null "$@"
}

# new_repo NAME [JUDGES_JSON]: base commit on main with the gate's inputs, then
# a small source change on `change`.
new_repo() {
  REPO="$ROOT/$1"
  mkdir -p "$REPO/src" "$REPO/skills/stages/check/scripts"
  g init -q -b main
  printf '# Agents\n\n## Unattended Shipping\n\n- Always-review paths: .github/**\n' >"$REPO/AGENTS.md"
  printf '{"judges": %s}\n' "${2:-[\"fable\", \"opus\"]}" >"$REPO/models.json"
  cp "$FACTS" "$REPO/skills/stages/check/scripts/risk-facts.sh"
  printf 'fn main() {}\n' >"$REPO/src/main.rs"
  g add -A
  g commit -q -m base
  g checkout -q -b change
  printf 'fn main() {\n    println!("hi");\n}\n' >"$REPO/src/main.rs"
  g add -A
  g commit -q -m change
}

# body LEVEL SHA JUDGE MODEL [SESSION]: a PR body with a filled Risk section;
# SESSION defaults to a valid judge sub-agent id, "-" omits the field, and ""
# writes an empty id.
body() {
  local session=", judge_session: a1b2c3d4e5f6a7b8c"
  if [ "$#" -ge 5 ]; then
    session=", judge_session: $5"
    [ "$5" = "-" ] && session=""
  fi
  printf '## Summary\n\nA change.\n\n## Risk\n\n**Verdict:** %s, judged on %s (judge: %s, judge_model: %s%s)\n\n- Size: 3 counted lines → ok\n\n## Exercised\n\nok\n' \
    "$1" "$2" "$3" "$4" "$session" >"$ROOT/body.md"
}

head_sha() { g rev-parse change; }

check_rc() { # <name> <want-rc> [ENV=VAL...]
  local name=$1 want=$2 rc=0 out
  shift 2
  out=$(cd "$REPO" && env "$@" bash "$GATE" main change "$ROOT/body.md" 2>&1) || rc=$?
  if [ "$rc" -eq "$want" ]; then
    PASSED=$((PASSED + 1))
    echo "ok   $name"
  else
    FAILED=$((FAILED + 1))
    echo "FAIL $name (rc=$rc, want $want)"
    printf '%s\n' "$out" | sed 's/^/     /'
  fi
}

check_out() { # <name> <want-substring>: the gate's output names the problem
  local name=$1 want=$2 out
  out=$(cd "$REPO" && bash "$GATE" main change "$ROOT/body.md" 2>&1) || true
  if grep -qF -- "$want" <<<"$out"; then
    PASSED=$((PASSED + 1))
    echo "ok   $name"
  else
    FAILED=$((FAILED + 1))
    echo "FAIL $name (output lacks '$want')"
    printf '%s\n' "$out" | sed 's/^/     /'
  fi
}

check_out_lacks() { # <name> <unwanted-substring> [ENV=VAL...]: the gate never echoes it
  local name=$1 unwanted=$2 out
  shift 2
  out=$(cd "$REPO" && env "$@" bash "$GATE" main change "$ROOT/body.md" 2>&1) || true
  if grep -qF -- "$unwanted" <<<"$out"; then
    FAILED=$((FAILED + 1))
    echo "FAIL $name (output contains '$unwanted')"
    printf '%s\n' "$out" | sed 's/^/     /'
  else
    PASSED=$((PASSED + 1))
    echo "ok   $name"
  fi
}

new_repo pass
body "low risk" "$(head_sha)" independent fable
check_rc "frontier model, head SHA, low risk passes" 0

new_repo nosession
body "low risk" "$(head_sha)" independent fable -
check_rc "low risk without judge_session fails" 1
check_out "low risk without judge_session names the field" "no judge_session after judge_model"

new_repo badsession
body "low risk" "$(head_sha)" independent fable "agent/abc"
check_rc "judge_session with a slash fails" 1
check_out "judge_session with a slash names the field" "judge_session is not [A-Za-z0-9-]+"
body "low risk" "$(head_sha)" independent fable "agent abc"
check_rc "judge_session with a space fails" 1

new_repo edgesession
body "low risk" "$(head_sha)" independent fable ""
check_rc "empty judge_session fails" 1
body "low risk" "$(head_sha)" independent fable "ab)c)"
check_rc "judge_session with a closing paren fails" 1
body "low risk" "$(head_sha)" independent fable "abc) trailing junk"
check_rc "judge_session followed by trailing text fails" 1
body "low risk" "$(head_sha)" independent fable "##[notice]x"
check_rc "judge_session with a runner command fails" 1
check_out_lacks "gate never echoes the judge_session value" "##["
body "low risk" "$(head_sha)" independent fable none
check_rc "judge_session none on an independent verdict fails" 1
check_out "judge_session none on an independent verdict names the field" "judge_session none means no judge sub-agent"
for v in None NONE; do
  body "low risk" "$(head_sha)" independent fable "$v"
  check_rc "judge_session $v on an independent verdict fails" 1
  check_out "judge_session $v is read as none" "judge_session none means no judge sub-agent"
done
printf '## Risk\n\n**Verdict:** low risk, judged on %s (judge: independent, judge_model: fable, judge_session: -)\n' \
  "$(head_sha)" >"$ROOT/body.md"
check_rc "a lone - judge_session fails" 1
check_out "a lone - judge_session names the shape" "judge_session is not [A-Za-z0-9-]+"
body "low risk" "$(head_sha)" same-session fable none
check_rc "same-session with judge_session none fails as same-session" 1
check_out "same-session with judge_session none names the judge" "judge is 'same-session', not independent"
check_out_lacks "judge_session none is valid on a same-session verdict" "judge_session none means"
printf '## Risk\n\n**Verdict:** low risk, judged on %s (judge: independent, judge_model: fable, judge_session: abc) and more\n' \
  "$(head_sha)" >"$ROOT/body.md"
check_rc "text after the verdict line's closing paren fails" 1

# Locale: the gate's ASCII classes must hold where a locale's [a-z] reaches é
# (glibc en_US.UTF-8 does; C.UTF-8 does not, so it could not tell).
wide_locale=""
for l in $(locale -a 2>/dev/null | grep -iE '^[a-z]{2}_[a-z]{2}\.utf-?8$' || true); do
  if LC_ALL=$l bash -c '[[ é =~ ^[a-z]$ ]]' 2>/dev/null; then wide_locale=$l; break; fi
done
if [ -n "$wide_locale" ]; then
  new_repo locale
  body "low risk" "$(head_sha)" independent fable "abcé"
  check_rc "non-ASCII judge_session fails under $wide_locale" 1 LC_ALL="$wide_locale"
  body "low risk" "$(head_sha)" independent "fablé"
  check_rc "non-ASCII judge_model fails under $wide_locale" 1 LC_ALL="$wide_locale"
  check_out_lacks "non-ASCII judge_model is never echoed under $wide_locale" "fablé" LC_ALL="$wide_locale"
  body "low risk" "$(head_sha)é" independent fable
  check_out_lacks "non-ASCII verdict SHA is never echoed under $wide_locale" "é" LC_ALL="$wide_locale"
else
  echo "SKIP locale fixtures: no installed locale whose [a-z] matches é"
fi

new_repo missing
printf '## Summary\n\nNo risk section.\n' >"$ROOT/body.md"
check_rc "missing Risk section fails" 1

new_repo stale
body "low risk" "$(g rev-parse main)" independent fable
check_rc "verdict on a stale SHA fails" 1

new_repo haiku
body "low risk" "$(head_sha)" independent haiku
check_rc "judge_model haiku fails" 1

new_repo review
body "needs review" "$(head_sha)" independent opus
check_rc "needs-review verdict fails" 1

new_repo same
body "low risk" "$(head_sha)" same-session fable
check_rc "same-session judge fails" 1

new_repo short
body "low risk" "$(g rev-parse --short change)" independent fable
check_rc "abbreviated SHA fails" 1

new_repo facts
mkdir -p "$REPO/.github/workflows"
printf 'name: x\n' >"$REPO/.github/workflows/x.yml"
g add -A
g commit -q -m ci
body "low risk" "$(head_sha)" independent fable
check_rc "low-risk claim on a diff with a risk-facts hit fails" 1

new_repo achanged
printf '#[test]\nfn t() {\n    assert_eq!(2, 2);\n}\n' >"$REPO/src/lib.rs"
g add -A
g commit -q -m base-test
g branch -q -f main
printf '#[test]\nfn t() {\n    assert!(2 > 0);\n}\n' >"$REPO/src/lib.rs"
g add -A
g commit -q -m loosen
body "low risk" "$(head_sha)" independent fable
check_rc "low-risk claim on a diff that edits an assertion in place fails" 1
check_out "the gate names the edited assertion" "assertions changed: src/lib.rs: 1"

new_repo selfallow
printf '{"judges": ["haiku"]}\n' >"$REPO/models.json"
g add -A
g commit -q -m judges
body "low risk" "$(head_sha)" independent haiku
check_rc "judges come from the base, so a PR cannot allowlist its own judge" 1

new_repo nojudges '[]'
body "low risk" "$(head_sha)" independent fable
check_rc "a base without judges fails closed" 1

new_repo crlf
body "low risk" "$(head_sha)" independent opus
sed 's/$/\r/' "$ROOT/body.md" >"$ROOT/crlf.md" && mv "$ROOT/crlf.md" "$ROOT/body.md"
check_rc "a CRLF body from the web editor parses" 0

new_repo label
printf '## Summary\n\nNo risk section.\n' >"$ROOT/body.md"
check_rc "the owner's label passes a PR without a verdict" 0 OWNER_REVIEWED=true

echo
echo "$PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
