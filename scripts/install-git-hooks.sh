#!/bin/bash
# Install the git hooks: zhrn plan guard delegation, staged secrets, Bun
# hollow tests and changed-skill validation.
# Usage: ./install-git-hooks.sh [--force]

set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || echo ".")"
# --git-path resolves to the common hooks dir from a linked worktree (where .git
# is a file) and honors core.hooksPath.
HOOKS_DIR="$(cd "$REPO_ROOT" && git rev-parse --path-format=absolute --git-path hooks 2>/dev/null || echo "$REPO_ROOT/.git/hooks")"

# ZGUARD-CORE-BEGIN
# Core guard logic the installed hooks re-extract on every run (from the staged
# installer when the commit changes it, from the pushed one at pre-push), so a
# core edit takes effect without a reinstall. Only the wrappers below are baked
# in at install time.
#   PLAN: every plan rule (proof re-execution, judge, lane, append-only, shape,
#       baseline, phase-done, trailer) lives in `zhrn plan guard`. The hooks
#       only call it: --staged at pre-commit and pre-merge-commit, --trailer at
#       prepare-commit-msg and commit-msg, --range <base>..<head> per pushed
#       ref at pre-push. Without a usable zhrn (not on PATH, or `zhrn plan
#       --help` exits non-zero) a change that touches .monows/plans/ is refused
#       with the install command on one line; any other change passes.
#   SECRETS: staged value-shaped secrets and secret-bearing filenames.
#   R7 Bun HOLLOW-TEST (Q4/Q5/Q18): every range that adds a `test()`/`it()`
#       (.only/.skip/.if/.each forms too, never .todo) whose callback holds no
#       `expect(x).[not.|resolves.|rejects.]<matcher>(`, `expect.assertions(n>=1)`
#       or `expect.hasAssertions()` is rejected, plan or no plan.
#       scripts/workflow/bun-hollow-tests.ts parses the range's test files with
#       the TypeScript compiler from cli/; a range with test files but no bun,
#       checker or typescript fails closed.
#   SKILLS: changed skills/<category>/<name>/SKILL.md files pass
#       scripts/ci/validate-skill.sh.

zhrn_plan_usable() {                   # 0 = zhrn on PATH answers `zhrn plan --help`
  command -v zhrn >/dev/null 2>&1 && zhrn plan --help >/dev/null 2>&1
}

zhrn_plan_touched() {                  # <base> <head>; ":" = index -> 0 = touches .monows/plans/
  # No diff filter: a deleted plan counts. A git error counts as touched.
  local base="$1" out
  git rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1 || base=$(git hash-object -t tree /dev/null)
  if [ "$2" = ":" ]; then
    out=$(git diff --cached --name-only "$base" -- .monows/plans/ 2>/dev/null) || return 0
  else
    out=$(git diff --name-only "$base" "$2" -- .monows/plans/ 2>/dev/null) || return 0
  fi
  [ -n "$out" ]
}

zhrn_guard_plan() {                    # <base> <head> <zhrn plan guard args...>
  local base="$1" head="$2"
  shift 2
  if zhrn_plan_usable; then
    zhrn plan guard "$@"
    return
  fi
  zhrn_plan_touched "$base" "$head" || return 0
  local next
  # shellcheck disable=SC2016 # literal command lines for the user to paste
  if [ -x "$HOME/.local/bin/zhrn" ] && "$HOME/.local/bin/zhrn" plan --help >/dev/null 2>&1; then
    next='export PATH="$HOME/.local/bin:$PATH"'
  else
    next="gh api -H 'Accept: application/vnd.github.raw' repos/tinhtute/monoharness/contents/scripts/install-zhrn.sh | bash"
  fi
  # shellcheck disable=SC2016 # the backticks are literal
  printf 'refused: zhrn: `zhrn plan` is missing or too old and this change touches .monows/plans/; next: %s\n' "$next" >&2
  return 1
}

zhrn_guard_revspec() {                 # <staged|push|pr> -> "<base>\t<head>"
  # The single source of the revision under test (ADR 0009). No call site
  # computes its own HEAD~1: a two-commit push, a squash-merge or a rebase
  # makes that window skip the very entries the guard exists to re-execute.
  # ":" as the head means the index.
  local event="$1" base="" head="" default_branch="${ZHRN_DEFAULT_BRANCH:-origin/master}"
  case "$event" in
    staged)
      printf 'HEAD\t:\n'
      return 0
      ;;
    push)
      head="${ZHRN_HEAD_SHA:-HEAD}"
      base="${ZHRN_BEFORE_SHA:-}"
      ;;
    pr)
      head="${ZHRN_HEAD_SHA:-HEAD}"
      base=$(git merge-base "${ZHRN_BASE_REF:-}" "$head" 2>/dev/null) || base=""
      ;;
    *)
      echo "❌ REVSPEC GUARD: unknown event '$event'" >&2
      return 1
      ;;
  esac
  # A branch creation reports the all-zero SHA; a force-push or a shallow
  # clone reports a commit this checkout does not have. Neither is a base.
  case "$base" in 0000000000000000000000000000000000000000) base="" ;; esac
  if [ -n "$base" ] && ! git rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1; then
    base=""
  fi
  if [ -z "$base" ]; then
    base=$(git merge-base "$default_branch" "$head" 2>/dev/null) || base=""
  fi
  if [ -z "$base" ]; then
    echo "❌ REVSPEC GUARD FAILED CLOSED: no base revision resolves for event '$event'." >&2
    echo "   tried: ZHRN_BEFORE_SHA/ZHRN_BASE_REF, then merge-base with $default_branch." >&2
    echo "   the checkout needs full history (actions/checkout fetch-depth: 0) to validate this range." >&2
    return 1
  fi
  printf '%s\t%s\n' "$base" "$head"
}

zhrn_bun_test_paths() {                # <base> <head>; ":" = index -> changed Bun test files
  # Bun's discovery patterns: *.test.*, *_test.*, *.spec.*, *_spec.* (js/ts/jsx/tsx).
  if [ "$2" = ":" ]; then
    git -c core.quotePath=false diff --cached --name-only --diff-filter=ACMR -M "$1" 2>/dev/null
  else
    git -c core.quotePath=false diff --name-only --diff-filter=ACMR -M "$1" "$2" 2>/dev/null
  fi | grep -E '(^|/)[^/]+[._](test|spec)\.[cm]?[jt]sx?$' | grep -vE '(^|/)node_modules/'
}

zhrn_guard_bun_hollow_tests() {        # <base> <head>; ":" = index
  # R7 for Bun: a property of the range, not of a Validation entry (Q18). A
  # range that changes no test file returns before bun is needed.
  local base="$1" head="$2" root scratch out rc checker=scripts/workflow/bun-hollow-tests.ts
  # A first commit has no HEAD: compare against the empty tree.
  git rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1 || base=$(git hash-object -t tree /dev/null)
  [ -n "$(zhrn_bun_test_paths "$base" "$head")" ] || return 0
  root=$(git rev-parse --show-toplevel) || return 1
  scratch=$(mktemp -d)
  # The checker comes from the revision under test, as the guard core does.
  if [ "$head" = ":" ]; then
    git show ":$checker" > "$scratch/check.ts" 2>/dev/null || cp "$root/$checker" "$scratch/check.ts" 2>/dev/null
  else
    git show "$head:$checker" > "$scratch/check.ts" 2>/dev/null || cp "$root/$checker" "$scratch/check.ts" 2>/dev/null
  fi
  if [ ! -s "$scratch/check.ts" ] || ! command -v bun >/dev/null 2>&1; then
    rm -rf "$scratch"
    echo "" >&2
    echo "❌ R7 HOLLOW-PROOF GUARD FAILED CLOSED: the range changes Bun test files but $checker or bun is missing." >&2
    return 1
  fi
  out=$(cd "$root" && bun "$scratch/check.ts" --range "$base" "$head" 2>&1) && rc=0 || rc=$?
  rm -rf "$scratch"
  [ "$rc" -eq 0 ] && return 0
  echo "" >&2
  if [ "$rc" -eq 1 ]; then
    echo "❌ R7 HOLLOW-PROOF GUARD REJECTED: the range adds Bun tests with no real assertion:" >&2
  else
    echo "❌ R7 HOLLOW-PROOF GUARD FAILED CLOSED: the Bun test checker could not run (exit $rc):" >&2
  fi
  printf '%s\n' "$out" | sed 's/^/     /' >&2
  return 1
}
zhrn_guard_staged_secrets() {          # <repo-root>
  # SECRETS: reject staged value-shaped secrets and secret-bearing filenames.
  # Reports file:line and the pattern name only; the matched value is never
  # printed. *.example/*.sample/*.template files are fixtures by convention:
  # exempt from the filename and url-credentials checks only (owner, 2026-09-29).
  local root="$1" f line n ex d hits=""
  # A git error (bad diff.* config, missing orderFile) must not skip the scan.
  git -C "$root" diff --cached --name-only -z --diff-filter=ACMRT >/dev/null 2>&1 || {
    echo "❌ SECRET GUARD REJECTED: git diff failed; staged content not scanned" >&2
    return 1
  }
  local aws='AKIA[0-9A-Z]{16}'
  local pkey='-----BEGIN ([A-Z]+ )*PRIVATE KEY-----'
  local ucred='[a-z][a-z0-9+.-]*://[^/:@[:space:]]+:[^/@[:space:]]+@'
  # -z names: no C-quoting of non-ASCII paths. --text: binary blobs are
  # scanned too (NULs dropped). Headers end at the first @@, so an added line
  # that itself starts with "++" is still content. Raw bytes only: no
  # textconv/external diff, and context lines still advance the counter.
  while IFS= read -r -d '' f; do
    ex=0
    case "$f" in *.example|*.sample|*.template) ex=1 ;; esac
    [ "$ex" = 1 ] || case "${f##*/}" in
      .env|.env.*|*.pem|*.key|*.p12) hits="$hits
   $f  secret-bearing filename" ;;
    esac
    d=$(set -o pipefail; git -C "$root" --literal-pathspecs -c diff.interHunkContext=0 diff --cached -U0 --no-color \
      --no-ext-diff --no-textconv --text -- "$f" | LC_ALL=C tr -d '\000') || { hits="$hits
   $f  diff failed, not scanned"; continue; }
    while IFS="$(printf '\t')" read -r n line; do
      [ -n "$n" ] || continue
      if [[ $line =~ $aws ]]; then hits="$hits
   $f:$n  aws-access-key"
      elif [[ $line =~ $pkey ]]; then hits="$hits
   $f:$n  private-key"
      elif [ "$ex" = 0 ] && [[ $line =~ $ucred ]]; then hits="$hits
   $f:$n  url-credentials"
      fi
    done <<< "$(printf '%s\n' "$d" | awk '
      /^@@/ { h = 1; s = $3; sub(/^\+/, "", s); sub(/,.*/, "", s); n = s + 0; next }
      h && /^\+/ { print n "\t" substr($0, 2); n++; next }
      h && /^ / { n++ }')"
  done < <(git -C "$root" diff --cached --name-only -z --diff-filter=ACMRT 2>/dev/null)
  if [ -n "$hits" ]; then
    echo "❌ SECRET GUARD REJECTED: staged content looks like a secret$hits" >&2
    echo "   Move it to an env var or untracked file, then git restore --staged <file>." >&2
    return 1
  fi
  return 0
}

zhrn_guard_staged_commit() {           # the staged pass of pre-commit and pre-merge-commit
  local failed=0 root="${ROOT:-$(git rev-parse --show-toplevel)}"
  echo "🔍 Plan guard, secrets and Bun hollow tests on the index..."
  zhrn_guard_plan HEAD : --staged || failed=1
  zhrn_guard_staged_secrets "$root" || failed=1
  zhrn_guard_bun_hollow_tests HEAD : || failed=1
  if [ "$failed" -gt 0 ]; then
    echo ""
    echo "❌ Commit guards rejected this commit."
    return 1
  fi
  echo "✅ Commit guards passed"
}

zhrn_validate_staged_skills() {        # changed SKILL.md files in the index
  local changed skill_file failed=0
  changed=$(git diff --cached --name-only | grep -E '(^|/)skills/[^/]+/[^/]+/SKILL\.md$' || true)
  if [ -z "$changed" ]; then
    echo "✅ No skill files changed"
    return 0
  fi
  while IFS= read -r skill_file; do
    [ -f "$skill_file" ] || continue
    echo "Checking: $skill_file"
    if [ -f scripts/ci/validate-skill.sh ]; then
      bash scripts/ci/validate-skill.sh "$skill_file" || { echo "❌ Validation failed: $skill_file"; failed=$((failed + 1)); }
    else
      # Fallback when the validator is absent: frontmatter only.
      grep -q "^---" "$skill_file" || { echo "❌ Missing frontmatter: $skill_file"; failed=$((failed + 1)); }
      grep -q "^name:" "$skill_file" || { echo "❌ Missing name: $skill_file"; failed=$((failed + 1)); }
      grep -q "^description:" "$skill_file" || { echo "❌ Missing description: $skill_file"; failed=$((failed + 1)); }
    fi
  done <<< "$changed"
  if [ "$failed" -gt 0 ]; then
    echo ""
    echo "❌ $failed skill(s) failed validation"
    echo "Fix issues before committing"
    return 1
  fi
  echo "✅ All skills validated"
}
# ZGUARD-CORE-END

function show_usage() {
  cat << 'USAGE'
Usage: install-git-hooks.sh [options]

Install the git hooks: zhrn plan guard delegation (pre-commit,
prepare-commit-msg, commit-msg, pre-merge-commit, pre-push), staged secrets,
Bun hollow tests and changed-skill validation.

Options:
  -h, --help       Show this help message
  -f, --force      Overwrite existing hooks

Examples:
  ./install-git-hooks.sh
  ./install-git-hooks.sh --force

from therealTINHTUTE with love
USAGE
}

function install_hook_file() {             # <new> <hook-file> <force>
  local new="$1" hook_file="$2" force="$3" name
  name=$(basename "$hook_file")
  # A kept stale hook calls the guard core with an outdated signature and
  # fails open, so an older hook of ours is always replaced. A hook that is
  # not ours is never overwritten without --force. The commit-msg hook from
  # before the zhrn plan guard carried no ZHRN_HOOK_SOURCE line; it is ours.
  if [ -f "$hook_file" ] && [ "$force" != "true" ]; then
    if cmp -s "$new" "$hook_file"; then
      rm -f "$new"
      echo "✅ $name hook up to date"
      return 0
    fi
    if ! grep -q '^ZHRN_HOOK_SOURCE=' "$hook_file" &&
      ! grep -qx '# Commit-msg hook: Validate conventional commit format' "$hook_file"; then
      rm -f "$new"
      echo "❌ a foreign $name hook exists at $hook_file"
      echo "Use --force to overwrite"
      return 1
    fi
    echo "🔄 replacing stale zhrn $name hook"
  fi

  mv "$new" "$hook_file" || return 1
  chmod +x "$hook_file"
  echo "✅ Created: $hook_file"
}

function create_pre_commit_hook() {
  local force="$1"
  local new="$HOOKS_DIR/pre-commit.tmp-zhrn"

  cat > "$new" << 'HOOK_EOF'
#!/bin/bash
# Pre-commit hook: zhrn plan guard --staged, staged secrets, Bun hollow tests,
# then changed-skill validation.
ROOT="$(git rev-parse --show-toplevel)" || exit 1
export ROOT
ZHRN_HOOK_SOURCE="$ROOT/scripts/install-git-hooks.sh"
export ZHRN_HOOK_SOURCE
ZHRN_HOOK_FN=create_pre_commit_hook
# This wrapper is baked in at install time; the core is re-extracted on every
# run. Compare the wrapper with its template so an edit cannot stay inert in an
# old install (failures.md, 2026-09-16).
if [ -f "$ZHRN_HOOK_SOURCE" ] && ! awk -v fn="function $ZHRN_HOOK_FN() {" 'index($0, fn) == 1 {f=1} f&&/<< .HOOK_EOF.$/{on=1;next} on&&$0=="HOOK_EOF"{exit} on' "$ZHRN_HOOK_SOURCE" | cmp -s - "$0"; then
  echo "❌ installed $(basename "$0") hook is stale against scripts/install-git-hooks.sh"
  echo "Re-install it: bash scripts/install-git-hooks.sh --force"
  exit 1
fi
_zhtmp=$(mktemp -d) || exit 1
trap 'rm -rf "$_zhtmp"' EXIT
# Enforce from the staged installer bytes when the installer itself is part of
# this commit; otherwise from the worktree copy.
GUARD_SRC="$ZHRN_HOOK_SOURCE"
if git diff --cached --name-only -- scripts/install-git-hooks.sh | grep -q . 2>/dev/null; then
  git show ":scripts/install-git-hooks.sh" > "$_zhtmp/src.sh" || { echo "❌ cannot resolve staged guard source"; exit 1; }
  GUARD_SRC="$_zhtmp/src.sh"
fi
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$GUARD_SRC" > "$_zhtmp/guard.sh" || {
  echo "❌ guard core extraction failed from $GUARD_SRC"; exit 1;
}
grep -q '^zhrn_guard_staged_commit()' "$_zhtmp/guard.sh" || { echo "❌ guard core incomplete"; exit 1; }
# shellcheck disable=SC1090
source "$_zhtmp/guard.sh"

zhrn_guard_staged_commit || exit 1
echo ""
echo "🔍 Validating changed skills..."
zhrn_validate_staged_skills || exit 1
exit 0
HOOK_EOF

  install_hook_file "$new" "$HOOKS_DIR/pre-commit" "$force"
}

function create_prepare_commit_msg_hook() {
  local force="$1"
  local new="$HOOKS_DIR/prepare-commit-msg.tmp-zhrn"

  cat > "$new" << 'HOOK_EOF'
#!/bin/bash
# Prepare-commit-msg hook: zhrn plan guard --trailer prepare adds the
# "Plan: <slug> phase: <phase>" trailer from the staged plan block. Without a
# usable zhrn there is nothing to add: pre-commit refuses a plan change then.
ROOT="$(git rev-parse --show-toplevel)" || exit 1
export ROOT
ZHRN_HOOK_SOURCE="$ROOT/scripts/install-git-hooks.sh"
export ZHRN_HOOK_SOURCE
ZHRN_HOOK_FN=create_prepare_commit_msg_hook
# This wrapper is baked in at install time; the core is re-extracted on every
# run. Compare the wrapper with its template so an edit cannot stay inert in an
# old install (failures.md, 2026-09-16).
if [ -f "$ZHRN_HOOK_SOURCE" ] && ! awk -v fn="function $ZHRN_HOOK_FN() {" 'index($0, fn) == 1 {f=1} f&&/<< .HOOK_EOF.$/{on=1;next} on&&$0=="HOOK_EOF"{exit} on' "$ZHRN_HOOK_SOURCE" | cmp -s - "$0"; then
  echo "❌ installed $(basename "$0") hook is stale against scripts/install-git-hooks.sh"
  echo "Re-install it: bash scripts/install-git-hooks.sh --force"
  exit 1
fi
_zhtmp=$(mktemp -d) || exit 1
trap 'rm -rf "$_zhtmp"' EXIT
# Enforce from the staged installer bytes when the installer itself is part of
# this commit; otherwise from the worktree copy.
GUARD_SRC="$ZHRN_HOOK_SOURCE"
if git diff --cached --name-only -- scripts/install-git-hooks.sh | grep -q . 2>/dev/null; then
  git show ":scripts/install-git-hooks.sh" > "$_zhtmp/src.sh" || { echo "❌ cannot resolve staged guard source"; exit 1; }
  GUARD_SRC="$_zhtmp/src.sh"
fi
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$GUARD_SRC" > "$_zhtmp/guard.sh" || {
  echo "❌ guard core extraction failed from $GUARD_SRC"; exit 1;
}
grep -q '^zhrn_guard_staged_commit()' "$_zhtmp/guard.sh" || { echo "❌ guard core incomplete"; exit 1; }
# shellcheck disable=SC1090
source "$_zhtmp/guard.sh"

zhrn_plan_usable || exit 0
zhrn plan guard --trailer prepare "$1"
HOOK_EOF

  install_hook_file "$new" "$HOOKS_DIR/prepare-commit-msg" "$force"
}

function create_commit_msg_hook() {
  local force="$1"
  local new="$HOOKS_DIR/commit-msg.tmp-zhrn"

  cat > "$new" << 'HOOK_EOF'
#!/bin/bash
# Commit-msg hook: conventional-commit subject, then zhrn plan guard --trailer
# check (a missing or mismatched plan trailer is refused).
ROOT="$(git rev-parse --show-toplevel)" || exit 1
export ROOT
ZHRN_HOOK_SOURCE="$ROOT/scripts/install-git-hooks.sh"
export ZHRN_HOOK_SOURCE
ZHRN_HOOK_FN=create_commit_msg_hook
# This wrapper is baked in at install time; the core is re-extracted on every
# run. Compare the wrapper with its template so an edit cannot stay inert in an
# old install (failures.md, 2026-09-16).
if [ -f "$ZHRN_HOOK_SOURCE" ] && ! awk -v fn="function $ZHRN_HOOK_FN() {" 'index($0, fn) == 1 {f=1} f&&/<< .HOOK_EOF.$/{on=1;next} on&&$0=="HOOK_EOF"{exit} on' "$ZHRN_HOOK_SOURCE" | cmp -s - "$0"; then
  echo "❌ installed $(basename "$0") hook is stale against scripts/install-git-hooks.sh"
  echo "Re-install it: bash scripts/install-git-hooks.sh --force"
  exit 1
fi
_zhtmp=$(mktemp -d) || exit 1
trap 'rm -rf "$_zhtmp"' EXIT
# Enforce from the staged installer bytes when the installer itself is part of
# this commit; otherwise from the worktree copy.
GUARD_SRC="$ZHRN_HOOK_SOURCE"
if git diff --cached --name-only -- scripts/install-git-hooks.sh | grep -q . 2>/dev/null; then
  git show ":scripts/install-git-hooks.sh" > "$_zhtmp/src.sh" || { echo "❌ cannot resolve staged guard source"; exit 1; }
  GUARD_SRC="$_zhtmp/src.sh"
fi
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$GUARD_SRC" > "$_zhtmp/guard.sh" || {
  echo "❌ guard core extraction failed from $GUARD_SRC"; exit 1;
}
grep -q '^zhrn_guard_staged_commit()' "$_zhtmp/guard.sh" || { echo "❌ guard core incomplete"; exit 1; }
# shellcheck disable=SC1090
source "$_zhtmp/guard.sh"

# The subject is the first line that is neither blank nor a comment; a trailer
# or body line can never stand in for it.
subject=$(awk '/^#/ || /^[[:space:]]*$/ {next} {print; exit}' "$1")
if ! printf '%s\n' "$subject" | grep -qE '^(feat|fix|docs|style|refactor|test|chore|perf|ci|build|revert)(\(.+\))?: .+'; then
  echo "❌ Invalid commit message format"
  echo ""
  echo "Expected: type(scope): description"
  echo "Types: feat, fix, docs, style, refactor, test, chore, perf, ci, build, revert"
  echo ""
  echo "Your subject:"
  echo "$subject"
  exit 1
fi
zhrn_guard_plan HEAD : --trailer check "$1" || exit 1
exit 0
HOOK_EOF

  install_hook_file "$new" "$HOOKS_DIR/commit-msg" "$force"
}

function create_pre_merge_commit_hook() {
  local force="$1"
  local new="$HOOKS_DIR/pre-merge-commit.tmp-zhrn"

  cat > "$new" << 'HOOK_EOF'
#!/bin/bash
# Pre-merge-commit hook: a merge git commits by itself (a clean `git merge` or
# `git pull`) runs this hook, never pre-commit. It runs the same staged pass
# (zhrn plan guard --staged, secrets, Bun hollow tests) and validates the skills
# the merge brings in. A fast-forward makes no commit and runs no hook.
ROOT="$(git rev-parse --show-toplevel)" || exit 1
export ROOT
ZHRN_HOOK_SOURCE="$ROOT/scripts/install-git-hooks.sh"
export ZHRN_HOOK_SOURCE
ZHRN_HOOK_FN=create_pre_merge_commit_hook
# This wrapper is baked in at install time; the core is re-extracted on every
# run. Compare the wrapper with its template so an edit cannot stay inert in an
# old install (failures.md, 2026-09-16).
if [ -f "$ZHRN_HOOK_SOURCE" ] && ! awk -v fn="function $ZHRN_HOOK_FN() {" 'index($0, fn) == 1 {f=1} f&&/<< .HOOK_EOF.$/{on=1;next} on&&$0=="HOOK_EOF"{exit} on' "$ZHRN_HOOK_SOURCE" | cmp -s - "$0"; then
  echo "❌ installed $(basename "$0") hook is stale against scripts/install-git-hooks.sh"
  echo "Re-install it: bash scripts/install-git-hooks.sh --force"
  exit 1
fi
_zhtmp=$(mktemp -d) || exit 1
trap 'rm -rf "$_zhtmp"' EXIT
# Enforce from the staged installer bytes when the installer itself is part of
# this commit; otherwise from the worktree copy.
GUARD_SRC="$ZHRN_HOOK_SOURCE"
if git diff --cached --name-only -- scripts/install-git-hooks.sh | grep -q . 2>/dev/null; then
  git show ":scripts/install-git-hooks.sh" > "$_zhtmp/src.sh" || { echo "❌ cannot resolve staged guard source"; exit 1; }
  GUARD_SRC="$_zhtmp/src.sh"
fi
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$GUARD_SRC" > "$_zhtmp/guard.sh" || {
  echo "❌ guard core extraction failed from $GUARD_SRC"; exit 1;
}
grep -q '^zhrn_guard_staged_commit()' "$_zhtmp/guard.sh" || { echo "❌ guard core incomplete"; exit 1; }
# shellcheck disable=SC1090
source "$_zhtmp/guard.sh"

zhrn_guard_staged_commit || exit 1
zhrn_validate_staged_skills || exit 1
exit 0
HOOK_EOF

  install_hook_file "$new" "$HOOKS_DIR/pre-merge-commit" "$force"
}

function create_pre_push_hook() {
  local force="$1"
  local new="$HOOKS_DIR/pre-push.tmp-zhrn"

  cat > "$new" << 'HOOK_EOF'
#!/bin/bash
# Pre-push hook: zhrn plan guard --range <base>..<head> once per pushed branch
# ref, base being the merge-base with the default branch (ADR 0009), plus the
# Bun hollow-test guard over the same range. pre-commit sees one commit at a
# time; the range catches what only the sequence breaks, before CI does.
ROOT="$(git rev-parse --show-toplevel)" || exit 1
export ROOT
ZHRN_HOOK_SOURCE="$ROOT/scripts/install-git-hooks.sh"
export ZHRN_HOOK_SOURCE
ZHRN_HOOK_FN=create_pre_push_hook
# This wrapper is baked in at install time; the core is re-extracted on every
# run. Compare the wrapper with its template so an edit cannot stay inert in an
# old install (failures.md, 2026-09-16).
if [ -f "$ZHRN_HOOK_SOURCE" ] && ! awk -v fn="function $ZHRN_HOOK_FN() {" 'index($0, fn) == 1 {f=1} f&&/<< .HOOK_EOF.$/{on=1;next} on&&$0=="HOOK_EOF"{exit} on' "$ZHRN_HOOK_SOURCE" | cmp -s - "$0"; then
  echo "❌ installed $(basename "$0") hook is stale against scripts/install-git-hooks.sh"
  echo "Re-install it: bash scripts/install-git-hooks.sh --force"
  exit 1
fi
_zhtmp=$(mktemp -d) || exit 1
trap 'rm -rf "$_zhtmp"' EXIT
refs=$(cat)
zero=0000000000000000000000000000000000000000
head_sha=$(git rev-parse HEAD)
# Enforce from the installer bytes being pushed, as CI does from its checkout.
git show "$head_sha:scripts/install-git-hooks.sh" > "$_zhtmp/src.sh" 2>/dev/null ||
  cp "$ZHRN_HOOK_SOURCE" "$_zhtmp/src.sh" || { echo "❌ cannot resolve guard source"; exit 1; }
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' "$_zhtmp/src.sh" > "$_zhtmp/guard.sh" || {
  echo "❌ guard core extraction failed"; exit 1;
}
grep -q '^zhrn_guard_plan()' "$_zhtmp/guard.sh" || { echo "❌ guard core incomplete"; exit 1; }
# shellcheck disable=SC1090
source "$_zhtmp/guard.sh"

failed=0
while read -r local_ref local_sha remote_ref _ <&3; do
  [ -n "$local_sha" ] && [ "$local_sha" != "$zero" ] || continue
  case "$remote_ref" in refs/heads/*) ;; *) continue ;; esac
  # A remote with no default branch yet (the first push of a new repository)
  # has no base: the range starts at the empty tree. Any other unresolved base
  # still fails closed.
  if revspec=$(ZHRN_BASE_REF="${ZHRN_DEFAULT_BRANCH:-origin/master}" \
    ZHRN_HEAD_SHA="$local_sha" zhrn_guard_revspec pr 2>"$_zhtmp/rev.err"); then :
  elif ! git rev-parse --verify --quiet "${ZHRN_DEFAULT_BRANCH:-origin/master}^{commit}" >/dev/null 2>&1; then
    revspec=$(printf '4b825dc642cb6eb9a060e54bf8d69288fbee4904\t%s' "$local_sha")
  else
    cat "$_zhtmp/rev.err" >&2; failed=1; continue
  fi
  gbase=$(printf '%s' "$revspec" | cut -f1)
  ghead=$(printf '%s' "$revspec" | cut -f2)
  zhrn_guard_bun_hollow_tests "$gbase" "$ghead" || failed=1
  echo "🔍 Plan guard on $local_ref ($gbase..$ghead)"
  zhrn_guard_plan "$gbase" "$ghead" --range "$gbase..$ghead" || failed=1
done 3<<< "$refs"

if [ "$failed" -gt 0 ]; then
  echo ""
  echo "❌ Guards rejected this push (CI would fail the same range)."
  exit 1
fi
exit 0
HOOK_EOF

  install_hook_file "$new" "$HOOKS_DIR/pre-push" "$force"
}

function main() {
  local force="false"

  while [[ $# -gt 0 ]]; do
    case $1 in
      -h|--help)
        show_usage
        exit 0
        ;;
      -f|--force)
        force="true"
        shift
        ;;
      *)
        echo "❌ Unknown option: $1"
        show_usage
        exit 1
        ;;
    esac
  done

  if [ ! -d "$HOOKS_DIR" ]; then
    echo "❌ Not a git repository"
    exit 1
  fi

  echo "🔧 Installing git hooks..."
  echo ""

  create_pre_commit_hook "$force" || exit 1
  create_prepare_commit_msg_hook "$force" || exit 1
  create_commit_msg_hook "$force" || exit 1
  create_pre_merge_commit_hook "$force" || exit 1
  create_pre_push_hook "$force" || exit 1

  echo ""
  echo "🎉 Git hooks installed successfully"
  echo ""
  echo "Hooks installed:"
  echo "  - pre-commit: zhrn plan guard --staged, secrets, Bun hollow tests, changed-skill validation"
  echo "  - prepare-commit-msg: zhrn plan guard --trailer prepare"
  echo "  - commit-msg: conventional-commit subject, zhrn plan guard --trailer check"
  echo "  - pre-merge-commit: the pre-commit pass on a merge git commits itself"
  echo "  - pre-push: zhrn plan guard --range and Bun hollow tests per pushed branch"
}

main "$@"
