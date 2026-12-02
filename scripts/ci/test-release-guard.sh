#!/usr/bin/env bash
# Fixture tests for scripts/ci/release-guard.sh: each case builds a throwaway
# repository and checks the exit code and the line that names the cause.
set -euo pipefail
# Run from inside a Git hook, the caller's GIT_* would steer fixture repos.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
root="$(cd "$(dirname "$0")/../.." && pwd)"
guard="$root/scripts/ci/release-guard.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
pass=0; failed=0
r=""
g() { git -C "$r" -c user.name=t -c user.email=t@t "$@"; }

# new <name> <package version> <readme version>: a repo with one commit, no tag.
new() {
  r="$tmp/$1"; mkdir -p "$r/cli"; git init -q -b master "$r"
  printf '{\n  "name": "zharness",\n  "version": "%s"\n}\n' "$2" > "$r/cli/package.json"
  printf 'Current release: v%s; see CHANGELOG.\n' "$3" > "$r/README.md"
  printf '# Changelog\n\n## [Unreleased]\n\n## [v0.1.0] — 2026-01-01\n\n- first (#1)\n' > "$r/CHANGELOG.md"
  g add -A; g commit -q -m init
}
# pr <n> <title> [subject]: a merge commit shaped like a merged pull request.
pr() {
  g switch -q -c "b$1"; echo "$1" > "$r/f$1"; g add -A; g commit -q -m "work $1"
  g switch -q master
  g merge -q --no-ff "b$1" -m "${3:-Merge pull request #$1 from o/b$1}" -m "$2"
}
# bump <version>: package.json and README only.
bump() {
  printf '{\n  "name": "zharness",\n  "version": "%s"\n}\n' "$1" > "$r/cli/package.json"
  printf 'Current release: v%s; see CHANGELOG.\n' "$1" > "$r/README.md"
}
# cut <version> <entry lines> [date]: bump, add a section, commit.
cut() {
  bump "$1"
  { printf '# Changelog\n\n## [Unreleased]\n\n## [v%s] — %s\n\n%s\n\n' "$1" "${3:-2026-02-02}" "$2"
    printf '## [v0.1.0] — 2026-01-01\n\n- first (#1), also #7 long ago\n'; } > "$r/CHANGELOG.md"
  g add -A; g commit -q -m "chore(release): $1"
}
# expect <label> <rc> [pattern]
expect() {
  local out rc=0
  out="$(RELEASE_GUARD_ROOT="$r" bash "$guard" 2>&1)" || rc=$?
  if [ "$rc" -eq "$2" ] && { [ -z "${3:-}" ] || printf '%s' "$out" | grep -qE "$3"; }; then
    echo "  ok  - $1"; pass=$((pass + 1))
  else
    echo "  FAIL - $1 (rc=$rc, want $2${3:+, want /$3/})"; printf '%s\n' "$out" | sed 's/^/        /'; failed=$((failed + 1))
  fi
}

new tagged 0.1.0 0.1.0; g tag cli/v0.1.0
expect "tagged release, README in step" 0 'no release cut to check'

new readme 0.1.0 0.0.9; g tag cli/v0.1.0
expect "README names another version" 1 'README.md says "Current release: v0.0.9", cli/package.json says 0.1.0'

new notag 0.1.0 0.1.0
expect "no tag reachable fails instead of passing empty" 1 'no cli/v\* tag reachable'

new cited 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"; pr 8 "fix: eight"
cut 0.2.0 '- seven (#7)
- eight, see #8.'
expect "release cut, every pull request cited" 0 '2 merged pull request\(s\) checked'

new uncited 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"; pr 8 "fix: eight"
cut 0.2.0 '- eight (#8)'
expect "release cut, one pull request not cited" 1 'cites none of: #7 \(merged since cli/v0.1.0\)'

new prefix 0.1.0 0.1.0; g tag cli/v0.1.0; pr 12 "feat: twelve"
cut 0.2.0 '- another (#123)'
expect "#123 does not cite #12" 1 'cites none of: #12 '

new oldsection 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"
cut 0.2.0 '- unrelated'
expect "a citation in an older section does not count" 1 'cites none of: #7 '

new exempt 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "docs(plans): seven"; pr 8 "fix: eight"
cut 0.2.0 '- eight (#8)'
printf '# header\n\n7 # plan notes only\n' > "$r/.changelogignore"
expect "an exemption with a reason passes" 0 'release-guard OK'

printf '7\n' > "$r/.changelogignore"
expect "an exemption with no reason fails" 1 '\.changelogignore: "7" is not "N # reason"'

new nosection 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"
bump 0.2.0; g add -A; g commit -q -m bump
expect "release cut with no dated section" 1 'no dated "## \[v0.2.0\] — YYYY-MM-DD" section'

new undated 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"
cut 0.2.0 '- seven (#7)' unreleased
expect "a section with no date is not a release section" 1 'no dated "## \[v0.2.0\]'

new relpr 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven"
g switch -q -c rel; cut 0.2.0 '- seven (#7)'; g switch -q master
g merge -q --no-ff rel -m "Merge pull request #9 from o/rel" -m "chore(release): zharness 0.2.0"
expect "the release pull request itself needs no entry" 0 '1 merged pull request\(s\) checked'

pr 5 "chore(release): tweak the bump script"
expect "a chore(release) title that sets no version still needs an entry" 1 'cites none of: #5 '

new squash 0.1.0 0.1.0; g tag cli/v0.1.0
echo s > "$r/s"; g add -A; g commit -q -m "feat: seven (#7)"
echo t > "$r/t"; g add -A; g commit -q -m "fix: closes the issue (#3) for good"
cut 0.2.0 '- nothing'
expect "a squash merge counts; a mid-subject (#N) does not" 1 'cites none of: #7 \(merged'

new upper 0.1.0 0.1.0; g tag cli/v0.1.0; pr 7 "feat: seven" "Merge Pull Request #7 from o/b7"
cut 0.2.0 '- nothing'
expect "the merge subject matches in any case" 1 'cites none of: #7 '

new rctag 0.1.0 0.1.0; g tag cli/v0.1.0; pr 3 "feat: three"; g tag cli/v0.2.0-rc.1; pr 4 "feat: four"
cut 0.2.0 '- four (#4)'
expect "a prerelease tag does not hide pull requests merged before it" 1 'cites none of: #3 \(merged since cli/v0.1.0\)'

new behind 0.2.0 0.2.0; g tag cli/v0.2.0; bump 0.1.9; g add -A; g commit -q -m back
expect "a version behind the tag fails" 1 'cli/package.json says 0.1.9, behind the tag cli/v0.2.0'

new custom 0.1.0 0.1.0; g tag cli/v0.1.0
pr 7 "Close the plan." "docs(plans): merge pull request #7 from o/b7"; pr 0 "feat: wave" "fix(skills): merge wave/T1"
cut 0.2.0 '- nothing'
expect "a hand-written merge subject names its pull request; a wave merge is not one" 1 'cites none of: #7 \(merged'

echo "release-guard: $pass passed, $failed failed"
[ "$failed" -eq 0 ]
