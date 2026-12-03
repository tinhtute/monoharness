#!/usr/bin/env bash
# models.json is the role -> model policy for the harness agents; each agents/*.md
# must carry the model its tier names, and every agent file must have a policy row.
set -euo pipefail
# Run from inside a Git hook, the caller's GIT_* would steer fixture repos.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
root="$(cd "$(dirname "$0")/../.." && pwd)"
policy="$root/models.json"
fail=0
listed=$(jq -r '.agents[].agent' "$policy" | sort)
present=$(cd "$root/agents" && ls *.md | sed 's/\.md$//' | sort)
if [ "$listed" != "$present" ]; then
  echo "agent files and models.json rows differ:"; diff <(echo "$listed") <(echo "$present") || true; fail=1
fi
for a in $listed; do
  want=$(jq -r --arg a "$a" '.tiers[(.agents[]|select(.agent==$a).tier)]' "$policy")
  jq -e --arg m "$want" '.available|index($m)' "$policy" >/dev/null || { echo "$a: tier model '$want' not in available"; fail=1; }
  f="$root/agents/$a.md"
  [ -f "$f" ] || continue
  got=$(awk '/^---$/{n++;next} n==1 && /^model:/{print $2}' "$f")
  name=$(awk '/^---$/{n++;next} n==1 && /^name:/{print $2}' "$f")
  [ "$got" = "$want" ] || { echo "$a: model '$got', policy wants '$want'"; fail=1; }
  want_e=$(jq -r --arg a "$a" '.agents[]|select(.agent==$a).effort // empty' "$policy")
  got_e=$(awk '/^---$/{n++;next} n==1 && /^effort:/{print $2}' "$f")
  [ -n "$want_e" ] || { echo "$a: models.json row has no effort"; fail=1; }
  [ "$got_e" = "$want_e" ] || { echo "$a: effort '$got_e', policy wants '$want_e'"; fail=1; }
  [ "$name" = "$a" ] || { echo "$a: frontmatter name '$name'"; fail=1; }
  adv=$(jq -r --arg a "$a" '.agents[]|select(.agent==$a).advisor // empty' "$policy")
  [ -z "$adv" ] || jq -e --arg m "$adv" '.available|index($m)' "$policy" >/dev/null || { echo "$a: advisor '$adv' not in available"; fail=1; }
  [ -z "$adv" ] || grep -q "\`$adv\` advisor" "$f" || { echo "$a: policy advisor '$adv' not named in the agent body"; fail=1; }
  grep -q '^maxTurns: [0-9]' "$f" || { echo "$a: missing maxTurns"; fail=1; }
  tools=$(awk '/^---$/{n++;next} n==1 && /^tools:/{sub(/^tools:[[:space:]]*/,"");print}' "$f")
  desc=$(awk '/^---$/{n++;next} n==1 && /^description:/{print}' "$f")
  edits=0
  case ", $tools," in *", Edit,"*|*", MultiEdit,"*|*", Write,"*|*", NotebookEdit,"*) edits=1 ;; esac
  if jq -e --arg a "$a" '.readOnly|index($a)' "$policy" >/dev/null; then
    [ -n "$tools" ] || { echo "$a: read-only agent has no tools allowlist"; fail=1; }
    [ "$edits" -eq 0 ] || { echo "$a: read-only agent allows an edit tool: $tools"; fail=1; }
  else
    # readOnly membership is pinned both ways: an agent that says it is
    # read-only, or whose allowlist has no edit tool, must be listed.
    if printf '%s' "$desc" | grep -qi 'read-only'; then echo "$a: description says read-only, but models.json readOnly omits it"; fail=1; fi
    if [ -n "$tools" ] && [ "$edits" -eq 0 ]; then echo "$a: tools allow no edit, but models.json readOnly omits it: $tools"; fail=1; fi
  fi
done
# read-only worktree fixture: a write into it must fail (root bypasses chmod).
if [ "$(id -u)" -eq 0 ]; then
  echo "skip read-only worktree fixture: running as root"
else
  fx=$(mktemp -d)
  trap 'chmod -R u+w "$fx" 2>/dev/null; rm -rf "$fx"' EXIT
  g() { git -C "$fx/r" -c user.name=t -c user.email=t@t "$@"; }
  git init -q "$fx/r"; echo a > "$fx/r/f"; g add f; g commit -q -m f
  ro=$(cd "$fx/r" && TMPDIR="$fx" bash "$root/scripts/workflow/readonly-worktree.sh" HEAD)
  if ( echo x > "$ro/f" ) 2>/dev/null || ( : > "$ro/new" ) 2>/dev/null; then
    echo "read-only worktree is writable"; fail=1
  fi
  # A gate still runs inside it: build output and temp files go to the
  # writable siblings the verifier uses for build output and TMPDIR.
  if ! ( cd "$ro" && export BUILD_OUTPUT_DIR="$ro/../target" TMPDIR="$ro/../tmp" &&
    t=$(mktemp) && echo ok > "$t" && : > "$BUILD_OUTPUT_DIR/build" && git status --porcelain >/dev/null ) 2>/dev/null; then
    echo "a gate cannot write its scratch next to the read-only worktree"; fail=1
  fi
  # The removal step the verifier names leaves no verify-ro.* directory or worktree entry.
  grep -q 'readonly-worktree.sh --remove' "$root/agents/verifier.md" || { echo "verifier.md does not name the worktree removal step"; fail=1; }
  ro_real=$(cd "$ro" && pwd -P) # git lists a worktree by its real path
  ( cd "$fx/r" && bash "$root/scripts/workflow/readonly-worktree.sh" --remove "$ro" ) || { echo "read-only worktree removal failed"; fail=1; }
  if compgen -G "$fx/verify-ro.*" >/dev/null || git -C "$fx/r" worktree list --porcelain | grep -qxF "worktree $ro_real"; then
    echo "read-only worktree removal left state behind"; fail=1
  fi
  mkdir -p "$fx/verify-ro.fake/tree" && chmod a-w "$fx/verify-ro.fake/tree"
  if bash "$root/scripts/workflow/readonly-worktree.sh" --remove "$fx/verify-ro.fake/tree" 2>/dev/null ||
    [ ! -d "$fx/verify-ro.fake/tree" ] || [ -w "$fx/verify-ro.fake/tree" ]; then
    echo "removal touched a verify-ro.*/tree directory that is not a linked git worktree"; fail=1
  fi
  chmod -R u+w "$fx/verify-ro.fake"
  if bash "$root/scripts/workflow/readonly-worktree.sh" --remove "$fx/r" 2>/dev/null; then
    echo "removal accepted a path readonly-worktree.sh did not create"; fail=1
  fi
fi
for a in $(jq -r '.readOnly[]' "$policy"); do
  grep -qxF -- "$a" <<<"$listed" || { echo "models.json readOnly names '$a', which has no agents row"; fail=1; }
done
# grill and brainstorm dispatch the architect for an adr-candidate trade-off;
# the sentence is prose, so pin it.
for s in grill brainstorm; do
  # shellcheck disable=SC2016 # the backticks are literal Markdown
  grep -qF 'dispatch the read-only `architect` agent' "$root/skills/stages/$s/references/$s.md" ||
    { echo "skills/stages/$s/references/$s.md no longer dispatches the read-only architect agent"; fail=1; }
done
# judges: models allowed to sign a low-risk verdict (scripts/ci/risk-verdict.sh).
jq -e '.judges | length > 0' "$policy" >/dev/null || { echo "models.json: judges is empty"; fail=1; }
for m in $(jq -r '.judges[]?' "$policy"); do
  jq -e --arg m "$m" '.available|index($m)' "$policy" >/dev/null || { echo "judge model '$m' not in available"; fail=1; }
done
[ "$fail" -eq 0 ] && echo "agent models OK ($(echo "$listed" | wc -l | tr -d ' ') agents)"
exit "$fail"
