#!/usr/bin/env bash
# Fixture tests for the ZGUARD-CORE guard (guard-v3 plan R1/R2; keeps the v2
# hardening semantics honest). Extracts the core exactly like CI does, then
# asserts observable guard behavior. Run: bash scripts/ci/test-guards.sh
set -u
cd "$(dirname "$0")/../.."
# Run from inside a Git hook, the caller's GIT_DIR/GIT_INDEX_FILE/... would
# steer every fixture's git command into the calling repository.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

GUARD=$(mktemp)
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' \
	scripts/install-git-hooks.sh > "$GUARD"
grep -q '^zhrn_guard_entries_of_file()' "$GUARD" || {
	echo "FAIL - guard core extraction failed"; exit 1; }
grep -q '^zhrn_guard_at_most_one_active_plan()' "$GUARD" || {
	echo "FAIL - R5 one-plan guard missing from core"; exit 1; }
grep -q '^zhrn_guard_completed_plan_phases_done()' "$GUARD" || {
	echo "FAIL - PHASE-DONE guard missing from core"; exit 1; }
grep -q '^zhrn_guard_revspec()' "$GUARD" || {
	echo "FAIL - revision selector missing from core"; exit 1; }
grep -q '^zhrn_guard_plan_paths()' "$GUARD" || {
	echo "FAIL - plan path selector missing from core"; exit 1; }
# shellcheck disable=SC1090
source "$GUARD"

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok  - $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL - $1"; }
# PLAN-SHAPE: every fixture plan staged under .monows/plans/active/ carries
# a well-formed Goal, so the guard under test is the only reason it fails.
GOAL='## Goal
- outcome: the fixture plan is guarded
- success_signal: the guard verdict matches the fixture
- authority: scripts/ci/test-guards.sh
- requirements:
  - R1: the guard runs | acceptance: `test -d .` | source: fixture
'
addgoal() { # <plan-file> — insert $GOAL after the frontmatter
	local t
	t=$(mktemp)
	G="$GOAL" awk '{print} /^---$/ && ++n == 2 {print ""; printf "%s", ENVIRON["G"]}' "$1" > "$t" && cat "$t" > "$1"
	rm -f "$t"
}

# S1 / R1: a verdict token quoted in a sub-bullet cannot shadow the
# entry's own first-line verdict (the guard-v3 first-line rule).
v=$(zhrn_anchored_verdict '- `2026-08-28T00:00:00Z` — gate verdict `APPROVED` (mode: gate)
  - quoted prior review: verdict: REQUEST_CHANGES
  - `test -d .`')
[ "$v" = "APPROVED" ] &&
	ok "S1 sub-bullet prose does not shadow first-line APPROVED" ||
	bad "S1 expected APPROVED, got '$v'"

# R1 converse: a genuine first-line REQUEST_CHANGES still wins.
v=$(zhrn_anchored_verdict '- `2026-08-28T00:00:00Z` — review verdict: REQUEST_CHANGES
  - quoted earlier: verdict: APPROVED
  - `false`')
[ "$v" = "REQUEST_CHANGES" ] &&
	ok "S1 genuine first-line REQUEST_CHANGES respected" ||
	bad "S1 converse expected REQUEST_CHANGES, got '$v'"

# R1 grammar: both verdict token forms are recognized.
v=$(zhrn_anchored_verdict '- `2026-08-28T00:00:00Z` — gate verdict: `APPROVE_WITH_REQUESTS`')
[ "$v" = "APPROVE_WITH_REQUESTS" ] &&
	ok "R1 colon form recognized" ||
	bad "R1 colon form expected APPROVE_WITH_REQUESTS, got '$v'"

v=$(zhrn_anchored_verdict '- `2026-08-28T00:00:00Z` — gate verdict `APPROVED` (no colon)')
[ "$v" = "APPROVED" ] &&
	ok "R1 backtick form recognized" ||
	bad "R1 backtick form expected APPROVED, got '$v'"

# R1: no verdict token on the first line -> empty (entry ignored), even
# when the body prose mentions one.
v=$(zhrn_anchored_verdict '- `2026-08-28T00:00:00Z` — narrative entry
  - sub-bullet mentions verdict: APPROVED')
[ -z "$v" ] &&
	ok "R1 verdictless first line yields no verdict despite body prose" ||
	bad "R1 expected empty verdict, got '$v'"

# S2 / R2: an entry without a leading timestamp is still split out as its
# own entry; indented lines continue the current entry.
tmp=$(mktemp -d)
mkdir -p "$tmp/out"
cat > "$tmp/plan.md" <<'EOF'
---
lane: high-risk
---

## Validation

- undated APPROVED entry for the fixture, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `test -d .`

- `2026-08-28T00:00:00Z` — dated sibling entry
  - `test -d .`

## Current State and Next Action

- after validation
EOF
zhrn_dump_entries "$tmp/plan.md" "$tmp/out"
count=$(ls "$tmp/out" | wc -l | tr -d '[:space:]')
[ "$count" -eq 2 ] &&
	ok "S2 undated entry split as its own entry (2 entries)" ||
	bad "S2 expected 2 entries, got $count"

if [ -f "$tmp/out/e0001.txt" ] && head -1 "$tmp/out/e0001.txt" | grep -q "^- undated"; then
	ok "S2 undated entry is first, full text preserved"
else
	bad "S2 undated entry content wrong"
fi

# S3 / R6 parity: fail-case rejects, pass-case accepts, same-session on a
# high-risk lane rejects. Fixtures mirror the repository's real entry
# grammar (verdict `APPROVED`, no colon) and carry frontmatter.
cat > "$tmp/old.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`
EOF
cat > "$tmp/new-fail.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- `2026-08-28T00:00:00Z` — new gate verdict `APPROVED` with a sabotaged proof
  - proof_classes: output, unit, integration
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd
  - `echo sabotaged-proof && false`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-fail.md" 2>/dev/null; then
	bad "S3 fail-case must reject"
else
	ok "S3 fail-case (sabotaged proof) rejects"
fi

cat > "$tmp/new-pass.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- `2026-08-28T00:00:00Z` — new gate verdict `APPROVED` with a clean proof
  - proof_classes: output, unit, integration
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd
  - `test -d .`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-pass.md" 2>/dev/null; then
	ok "S3 pass-case accepts"
else
	bad "S3 pass-case must accept"
fi

cat > "$tmp/new-judge.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- `2026-08-28T00:00:00Z` — gate verdict `APPROVED` judged same-session
  - proof_classes: output, unit, integration
  - judge: `same-session`
  - `test -d .`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-judge.md" 2>/dev/null; then
	bad "S3 same-session on high-risk lane must reject"
else
	ok "S3 same-session judge on high-risk lane rejects"
fi

cat > "$tmp/new-full-ss.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- [2026-08-30 (initiative close)] mode `full` verdict `APPROVED` — judge: `same-session`
  - proof_classes: output, unit, integration
  - `test -d .`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-full-ss.md" 2>/dev/null; then
	bad "H3 mode full + same-session must reject"
else
	ok "H3 mode full + same-session rejects"
fi

cat > "$tmp/new-gate-ss.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- [2026-08-30 (gate)] mode `gate` verdict `APPROVED` — judge: `same-session`
  - proof_classes: output, unit, integration
  - `test -d .`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-gate-ss.md" 2>/dev/null; then
	ok "H3 mode gate + same-session on normal lane accepts"
else
	bad "H3 mode gate + same-session must accept"
fi

cat > "$tmp/new-gate-quote-full.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- [2026-08-30 (gate)] mode `gate` verdict `APPROVED` — judge: `same-session`
  - proof_classes: output, unit, integration
  - prior close quoted: mode: full
  - `test -d .`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-gate-quote-full.md" 2>/dev/null; then
	ok "H3 quoted mode-full in a gate sub-bullet still accepts"
else
	bad "H3 quoted mode-full in body must not reject a gate entry"
fi

# S2/R2 end-to-end: a newly added UNDATED APPROVED entry is visible to the
# whole guard flow and its proofs are re-executed (fail-case rejects).
cat > "$tmp/new-undated-fail.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — older entry, already on record
  - `test -d .`

- undated entry, verdict `APPROVED`, invisible to the v2 guard
  - proof_classes: output, unit, integration
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd
  - `echo undated-sabotage && false`
EOF
if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/new-undated-fail.md" 2>/dev/null; then
	bad "S2 undated APPROVED entry must be re-executed (fail-case must reject)"
else
	ok "S2 undated APPROVED entry is now guarded (fail-case rejects)"
fi

# LANE: check.md § Lane Matrix is the single source of truth. Its "Required
# proof" and "Judge" columns must agree with the guard, and each lane has a
# positive and a missing-proof case. Changing one side alone fails here.
matrix=$(awk '/^## Lane Matrix/{on=1} on && /^\| `/{print}' skills/stages/check/references/check.md)
[ "$(printf '%s\n' "$matrix" | grep -c .)" = 3 ] &&
	ok "LANE matrix has exactly three lane rows" ||
	bad "LANE matrix rows not found in check.md"
for lane in tiny normal high-risk; do
	row=$(printf '%s\n' "$matrix" | awk -F'|' -v l="\`$lane\`" '{g=$2; gsub(/ /,"",g)} g==l')
	doc=$(printf '%s\n' "$row" | awk -F'|' '{print $3}' | tr -d '`,' | xargs)
	judge=$(printf '%s\n' "$row" | awk -F'|' '{print $6}' | tr -d '`' | xargs)
	[ "$doc" = "$(zhrn_lane_required_proof "$lane")" ] &&
		ok "LANE $lane required proof matches guard ($doc)" ||
		bad "LANE $lane doc proof '$doc' != guard '$(zhrn_lane_required_proof "$lane")'"
	req=$(zhrn_lane_required_proof "$lane" | sed 's/ /, /g')
	for kind in pos miss ss; do
		classes="$req"; j=independent
		[ "$kind" = miss ] && classes=$(printf '%s' "$req" | sed -E 's/(, )?[a-z]+$//')
		[ "$kind" = ss ] && j=same-session
		printf -- '---\nlane: %s\n---\n\n## Validation\n\n- `2026-08-27T00:00:00Z` — older entry, already on record\n  - `test -d .`\n\n- `2026-09-03T00:00:00Z` — phase `main` — verdict: APPROVED — mode: gate\n  - `test -d .`\n  - proof_classes: %s\n  - judge: %s\n  - judge_model: fable\n  - judged_sha: 0123abcd\n' \
			"$lane" "$classes" "$j" > "$tmp/lane-$kind.md"
	done
	zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/lane-pos.md" >/dev/null 2>&1 &&
		ok "LANE $lane positive case accepts" || bad "LANE $lane positive case must accept"
	if err=$(zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/lane-miss.md" 2>&1 >/dev/null); then
		bad "LANE $lane missing-proof case must reject"
	else
		want=$(zhrn_lane_required_proof "$lane" | awk '{print $NF}')
		printf '%s' "$err" | grep -q "missing from proof_classes: $want" &&
			ok "LANE $lane missing proof rejects naming '$want'" ||
			bad "LANE $lane rejection does not name '$want': $err"
	fi
	if zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/lane-ss.md" >/dev/null 2>&1; then
		got="same-session allowed"
	else
		got=independent
	fi
	[ "$got" = "$judge" ] &&
		ok "LANE $lane judge rule matches guard ($judge)" ||
		bad "LANE $lane doc judge '$judge' but guard behaves as '$got'"
done

# PATH: final-mode rule. A normal single-phase plan closes on a same-session
# gate; high-risk and explicit full both demand an independent judge.
mk_final() {
	printf -- '---\nlane: %s\n---\n\n## Validation\n\n- `2026-08-27T00:00:00Z` — older entry, already on record\n  - `test -d .`\n\n- `2026-09-03T00:00:00Z` — phase `main` — verdict: APPROVED — mode: %s\n  - `test -d .`\n  - proof_classes: output, unit, integration\n  - judge: same-session\n' "$1" "$2" > "$3"
}
mk_final normal gate "$tmp/path-normal.md"
mk_final high-risk full "$tmp/path-hr.md"
mk_final normal full "$tmp/path-explicit.md"
zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/path-normal.md" >/dev/null 2>&1 &&
	ok "PATH normal single-phase final gate (same-session) accepts" || bad "PATH normal final gate must accept"
zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/path-hr.md" >/dev/null 2>&1 &&
	bad "PATH high-risk final full must require independent judge" || ok "PATH high-risk final full requires independent judge"
zhrn_guard_entries_of_file p.md "$tmp/old.md" "$tmp/path-explicit.md" >/dev/null 2>&1 &&
	bad "PATH explicit full must require independent judge" || ok "PATH explicit full requires independent judge"

# S4 portability: the pre-commit hook's shebang is `#!/bin/bash`, which on
# macOS is bash 3.2 — no associative arrays, and a hex array subscript there is
# evaluated as arithmetic and kills the shell. Re-run the two decisive cases
# under a legacy bash if one is present, so the guard core can never regress
# into a bash-4-only construct. Old side carries an entry in both cases: that
# is what populates the hash set and what used to blow up.
LEGACY_BASH=""
for cand in /bin/bash /usr/local/bin/bash-3.2; do
	if [ -x "$cand" ] && case "$("$cand" -c 'echo ${BASH_VERSINFO[0]}')" in 3) true ;; *) false ;; esac; then
		LEGACY_BASH="$cand"
		break
	fi
done

if [ -n "$LEGACY_BASH" ]; then
	cat > "$tmp/legacy-old.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — an entry already on record
  - `test -d .`
EOF
	cat > "$tmp/legacy-pass.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — an entry already on record
  - `test -d .`

- `2026-08-28T00:00:00Z` — honest work, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd
  - `test -d .`
EOF
	cat > "$tmp/legacy-fail.md" <<'EOF'
---
lane: high-risk
---

## Validation

- `2026-08-27T00:00:00Z` — an entry already on record
  - `test -d .`

- `2026-08-28T00:00:00Z` — verdict `APPROVED` with a sabotaged proof
  - proof_classes: output, unit, integration
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd
  - `echo legacy-sabotage && false`
EOF
	legacy_run() {                            # <new-file>; echoes the guard exit code
		"$LEGACY_BASH" -c '
			source "$1" || exit 90
			zhrn_guard_entries_of_file p.md "$2" "$3" >/dev/null 2>&1
		' _ "$GUARD" "$tmp/legacy-old.md" "$1"
		echo $?
	}

	rc=$(legacy_run "$tmp/legacy-pass.md")
	[ "$rc" = 0 ] &&
		ok "S4 legacy bash ($("$LEGACY_BASH" -c 'echo $BASH_VERSION')): honest entry accepted" ||
		bad "S4 legacy bash: honest entry must be accepted, guard exited $rc"

	rc=$(legacy_run "$tmp/legacy-fail.md")
	[ "$rc" != 0 ] &&
		ok "S4 legacy bash: sabotaged entry rejected" ||
		bad "S4 legacy bash: sabotaged entry must be rejected"
else
	echo "  skip - S4 legacy bash 3.x not found on this machine"
fi

# S5 / #85: entry hashes must not depend on trailing blank lines. When
# `## Validation` is the final section, the last entry ends at EOF; appending a
# new entry below gives it a trailing blank line. Before the fix that changed
# its hash and R2 re-executed an entry nobody had touched. The old-side proof
# carries an observable side effect so a re-run is visible in the output.
cat > "$tmp/tail-old.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-08-27T00:00:00Z` — entry already on record, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `echo MARKER-OLD-ENTRY-RERUN`
EOF
cat > "$tmp/tail-new.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-08-27T00:00:00Z` — entry already on record, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `echo MARKER-OLD-ENTRY-RERUN`

- `2026-08-28T00:00:00Z` — newly appended entry, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `test -d .`
EOF
s5out=$(zhrn_guard_entries_of_file p.md "$tmp/tail-old.md" "$tmp/tail-new.md" 2>&1)
s5rc=$?
[ "$s5rc" -eq 0 ] &&
	ok "S5 appending to a trailing Validation section is accepted" ||
	bad "S5 append must be accepted, guard exited $s5rc"

if printf '%s' "$s5out" | grep -q MARKER-OLD-ENTRY-RERUN; then
	bad "S5 untouched entry was re-executed (#85: trailing blank line changed its hash)"
else
	ok "S5 untouched entry is not re-executed when a sibling is appended"
fi

# R5: at most one non-empty .monows/plans/active/*.md. Zero is idle. Empty files
# do not count. No `local -A`.
r5=$(mktemp -d)
mkdir -p "$r5/.monows/plans/active"
if zhrn_guard_at_most_one_active_plan "$r5" 2>/dev/null; then
	ok "R5 zero active plans accepted"
else
	bad "R5 zero must accept"
fi
printf 'one\n' > "$r5/.monows/plans/active/one.md"
if zhrn_guard_at_most_one_active_plan "$r5" 2>/dev/null; then
	ok "R5 one active plan accepted"
else
	bad "R5 one must accept"
fi
printf 'two\n' > "$r5/.monows/plans/active/two.md"
if zhrn_guard_at_most_one_active_plan "$r5" 2>/dev/null; then
	bad "R5 two active plans must reject"
else
	ok "R5 two active plans rejected"
fi
: > "$r5/.monows/plans/active/two.md"
if zhrn_guard_at_most_one_active_plan "$r5" 2>/dev/null; then
	ok "R5 empty second file does not count"
else
	bad "R5 empty second file must not reject"
fi
rm -rf "$r5"

# ---------------------------------------------------------------------------
# ADR 0009: revision selection is centralized. These fixtures need real git
# history, so each builds a throwaway repo and runs the guard inside it.
# ---------------------------------------------------------------------------
gfix() { # <dir> — a repo with identity configured and nothing else
	git -C "$1" init -q
	git -C "$1" config user.email guard@test
	git -C "$1" config user.name guard
	git -C "$1" config commit.gpgsign false
}
gplan() { # <file> <marker-for-old-entry>
	mkdir -p "$(dirname "$1")"
	cat > "$1" <<EOF
---
lane: normal
---

$GOAL
## Validation

- \`2026-09-01T00:00:00Z\` — first gate, verdict \`APPROVED\`
  - proof_classes: output, unit, integration
  - \`test -d . && echo $2\`
EOF
}

# S6: a plan closing out moves active/ -> completed/. The entries it lands in
# that same commit must be guarded (the old active/-only selector saw nothing),
# and the entries it already carried must not be re-executed.
s6=$(mktemp -d)
gfix "$s6"
gplan "$s6/.monows/plans/active/p.md" MARKER-S6-OLD
git -C "$s6" add -A >/dev/null && git -C "$s6" commit -qm base
mkdir -p "$s6/.monows/plans/completed"
git -C "$s6" mv .monows/plans/active/p.md .monows/plans/completed/p.md
cat >> "$s6/.monows/plans/completed/p.md" <<'EOF'

- `2026-09-02T00:00:00Z` — closing gate, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `false`
EOF
git -C "$s6" add -A >/dev/null
s6rev=$( cd "$s6" && zhrn_guard_revspec staged )
s6base=$(printf '%s' "$s6rev" | cut -f1)
s6head=$(printf '%s' "$s6rev" | cut -f2)
s6paths=$( cd "$s6" && zhrn_guard_plan_paths "$s6base" "$s6head" )
[ "$s6paths" = ".monows/plans/completed/p.md" ] &&
	ok "S6 selector sees a plan renamed into completed/" ||
	bad "S6 selector returned '$s6paths', want .monows/plans/completed/p.md"

s6tmp=$(mktemp -d)
s6out=$( cd "$s6" && zhuards_guard_plans "$s6paths" "$s6base" "$s6head" "$s6tmp" 2>&1 )
s6rc=$?
[ "$s6rc" -ne 0 ] &&
	ok "S6 a failing proof landed with the closure is rejected" ||
	bad "S6 closure entry must be guarded, guard exited $s6rc"
if printf '%s' "$s6out" | grep -q MARKER-S6-OLD; then
	bad "S6 the renamed plan's pre-existing entry was re-executed"
else
	ok "S6 rename resolves to the predecessor; old entries are not re-run"
fi
rm -rf "$s6" "$s6tmp"

# S6b: v0.31.0 moves docs/plans/ to .monows/plans/. Entries the moved plans
# already carried must not be re-executed; one added in the move still is.
s6b=$(mktemp -d)
gfix "$s6b"
gplan "$s6b/docs/plans/completed/q.md" MARKER-S6B-DONE
gplan "$s6b/docs/plans/active/p.md" MARKER-S6B-ACTIVE
git -C "$s6b" add -A >/dev/null && git -C "$s6b" commit -qm base
mkdir -p "$s6b/.monows"
git -C "$s6b" mv docs/plans .monows/plans
cat >> "$s6b/.monows/plans/active/p.md" <<'EOF'

- `2026-09-02T00:00:00Z` — move gate, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `false`
EOF
git -C "$s6b" add -A >/dev/null
s6brev=$( cd "$s6b" && zhrn_guard_revspec staged )
s6bpaths=$( cd "$s6b" && zhrn_guard_plan_paths "$(printf '%s' "$s6brev" | cut -f1)" "$(printf '%s' "$s6brev" | cut -f2)" )
s6btmp=$(mktemp -d)
s6bout=$( cd "$s6b" && zhuards_guard_plans "$s6bpaths" "$(printf '%s' "$s6brev" | cut -f1)" "$(printf '%s' "$s6brev" | cut -f2)" "$s6btmp" 2>&1 )
s6brc=$?
[ "$s6brc" -ne 0 ] &&
	ok "S6b an entry added in the layout move is guarded" ||
	bad "S6b the move's new entry must be guarded, guard exited $s6brc"
if printf '%s' "$s6bout" | grep -q 'MARKER-S6B'; then
	bad "S6b moved plans' pre-existing entries were re-executed"
else
	ok "S6b docs/plans -> .monows/plans resolves to the predecessor"
fi
rm -rf "$s6b" "$s6btmp"

# S6c: v0.37.0 moves .harness/plans/ to .monows/plans/. Same contract as S6b.
s6c=$(mktemp -d)
gfix "$s6c"
gplan "$s6c/.harness/plans/completed/q.md" MARKER-S6C-DONE
gplan "$s6c/.harness/plans/active/p.md" MARKER-S6C-ACTIVE
git -C "$s6c" add -A >/dev/null && git -C "$s6c" commit -qm base
mkdir -p "$s6c/.monows"
git -C "$s6c" mv .harness/plans .monows/plans
cat >> "$s6c/.monows/plans/active/p.md" <<'EOF'

- `2026-09-02T00:00:00Z` — move gate, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `false`
EOF
git -C "$s6c" add -A >/dev/null
s6crev=$( cd "$s6c" && zhrn_guard_revspec staged )
s6cpaths=$( cd "$s6c" && zhrn_guard_plan_paths "$(printf '%s' "$s6crev" | cut -f1)" "$(printf '%s' "$s6crev" | cut -f2)" )
s6ctmp=$(mktemp -d)
s6cout=$( cd "$s6c" && zhuards_guard_plans "$s6cpaths" "$(printf '%s' "$s6crev" | cut -f1)" "$(printf '%s' "$s6crev" | cut -f2)" "$s6ctmp" 2>&1 )
s6crc=$?
[ "$s6crc" -ne 0 ] &&
	ok "S6c an entry added in the layout move is guarded" ||
	bad "S6c the move's new entry must be guarded, guard exited $s6crc"
if printf '%s' "$s6cout" | grep -q 'MARKER-S6C'; then
	bad "S6c moved plans' pre-existing entries were re-executed"
else
	ok "S6c .harness/plans -> .monows/plans resolves to the predecessor"
fi
rm -rf "$s6c" "$s6ctmp"

# S7: a push carrying two commits. The entry lands in the first of them, so a
# HEAD~1..HEAD window never sees it; the range base does.
s7=$(mktemp -d)
gfix "$s7"
printf 'seed\n' > "$s7/seed.txt"
git -C "$s7" add -A >/dev/null && git -C "$s7" commit -qm seed
s7base=$(git -C "$s7" rev-parse HEAD)
gplan "$s7/.monows/plans/active/p.md" MARKER-S7
cat >> "$s7/.monows/plans/active/p.md" <<'EOF'

- `2026-09-02T00:00:00Z` — second gate, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `false`
EOF
git -C "$s7" add -A >/dev/null && git -C "$s7" commit -qm "plan lands here"
printf 'unrelated\n' > "$s7/other.txt"
git -C "$s7" add -A >/dev/null && git -C "$s7" commit -qm "unrelated follow-up"
s7head=$(git -C "$s7" rev-parse HEAD)

s7prev=$( cd "$s7" && zhrn_guard_plan_paths "$s7head~1" "$s7head" )
[ -z "$s7prev" ] &&
	ok "S7 the single-commit window is blind to the earlier commit's plan" ||
	bad "S7 fixture is not exercising the gap: HEAD~1 window saw '$s7prev'"

s7paths=$( cd "$s7" && zhrn_guard_plan_paths "$s7base" "$s7head" )
[ "$s7paths" = ".monows/plans/active/p.md" ] &&
	ok "S7 the range selector sees the plan across both commits" ||
	bad "S7 range selector returned '$s7paths'"

s7tmp=$(mktemp -d)
( cd "$s7" && zhuards_guard_plans "$s7paths" "$s7base" "$s7head" "$s7tmp" ) >/dev/null 2>&1
s7rc=$?
[ "$s7rc" -ne 0 ] &&
	ok "S7 the failing proof pushed two commits back is rejected" ||
	bad "S7 range guard must reject, exited $s7rc"

# revspec resolves that same range from the push event's before-SHA.
s7rev=$( cd "$s7" && ZHRN_BEFORE_SHA="$s7base" ZHRN_HEAD_SHA="$s7head" \
	zhrn_guard_revspec push )
[ "$s7rev" = "$(printf '%s\t%s' "$s7base" "$s7head")" ] &&
	ok "revspec push resolves the event's before-SHA as the base" ||
	bad "revspec push returned '$s7rev'"

# Fail closed: no before-SHA, no default branch to fall back to.
s7fc=$( cd "$s7" && ZHRN_BEFORE_SHA="" ZHRN_HEAD_SHA="$s7head" \
	ZHRN_DEFAULT_BRANCH=origin/does-not-exist zhrn_guard_revspec push 2>&1 )
s7fcrc=$?
[ "$s7fcrc" -ne 0 ] && printf '%s' "$s7fc" | grep -q "FAILED CLOSED" &&
	ok "revspec with no resolvable base fails closed instead of guessing" ||
	bad "revspec must fail closed, exited $s7fcrc (out: $s7fc)"

if ( cd "$s7" && zhrn_guard_revspec bogus ) >/dev/null 2>&1; then
	bad "revspec must reject an unknown event"
else
	ok "revspec rejects an unknown event"
fi
rm -rf "$s7" "$s7tmp"

# HG (issue #210): CI's hook-guard enforces the base revision's guard. Commit B
# neuters R2 (proofs always pass) and lands an APPROVED entry whose proof
# fails; the head guard alone accepts it, the base-pinned guard must not.
HG="$PWD/scripts/ci/hook-guard.sh"
hg=$(mktemp -d)
gfix "$hg"
mkdir -p "$hg/scripts"
cp scripts/install-git-hooks.sh "$hg/scripts/install-git-hooks.sh"
# From a read-only worktree (verifier) the copy keeps mode 0444.
chmod u+w "$hg/scripts/install-git-hooks.sh"
printf 'seed\n' > "$hg/seed.txt"
git -C "$hg" add -A >/dev/null && git -C "$hg" commit -qm base
hgbase=$(git -C "$hg" rev-parse HEAD)
awk '{print} /^zhrn_run_proof\(\) \{/{print "  return 0"}' scripts/install-git-hooks.sh \
	> "$hg/scripts/install-git-hooks.sh"
gplan "$hg/.monows/plans/active/p.md" 'MARKER-HG; false'
git -C "$hg" add -A >/dev/null && git -C "$hg" commit -qm "neuter R2 + failing proof"
hghead=$(git -C "$hg" rev-parse HEAD)
hgtmp=$(mktemp -d)
awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' \
	"$hg/scripts/install-git-hooks.sh" > "$hgtmp/head.sh"
# shellcheck disable=SC1091
( cd "$hg" && source "$hgtmp/head.sh" &&
	zhuards_guard_plans .monows/plans/active/p.md "$hgbase" "$hghead" "$hgtmp" ) >/dev/null 2>&1 &&
	ok "HG fixture: the neutered head guard accepts the failing proof" ||
	bad "HG fixture is not exercising the gap: the head guard rejected"
( cd "$hg" && ZHRN_BEFORE_SHA="$hgbase" ZHRN_HEAD_SHA="$hghead" bash "$HG" push ) >/dev/null 2>&1 &&
	bad "HG push: a commit that neuters its own guard must be rejected" ||
	ok "HG push: the base-pinned guard rejects the neutered commit"
( cd "$hg" && ZHRN_BASE_REF="$hgbase" ZHRN_HEAD_SHA="$hghead" bash "$HG" pr ) >/dev/null 2>&1 &&
	bad "HG pr: a commit that neuters its own guard must be rejected" ||
	ok "HG pr: the base-pinned guard rejects the neutered commit"

# HG control: an honest installer edit with a passing proof runs both guards
# and passes.
git -C "$hg" reset -q --hard "$hgbase"
printf '# honest edit\n' >> "$hg/scripts/install-git-hooks.sh"
gplan "$hg/.monows/plans/active/p.md" MARKER-HG-OK
git -C "$hg" add -A >/dev/null && git -C "$hg" commit -qm "honest edit"
hgout=$( cd "$hg" && ZHRN_BEFORE_SHA="$hgbase" ZHRN_HEAD_SHA="$(git rev-parse HEAD)" bash "$HG" push 2>&1 )
hgrc=$?
[ "$hgrc" -eq 0 ] && printf '%s' "$hgout" | grep -q '== base guard' &&
	printf '%s' "$hgout" | grep -q '== head guard' &&
	ok "HG an honest installer edit passes both base and head guards" ||
	bad "HG honest edit expected rc 0 with both guards, got $hgrc (out: $hgout)"
rm -rf "$hg" "$hgtmp"

# HG old core: a base core from before the rename defines only the old
# function prefix. The guard scripts call zhrn_* directly, so that base fails
# closed instead of guarding through an alias. The old names are assembled at
# run time so this file holds no pre-rename literal.
hg_oldp="zhar""ness" hg_olde="ZHAR""NESS"
hgo=$(mktemp -d)
gfix "$hgo"
mkdir -p "$hgo/scripts"
sed "s/zhrn_/${hg_oldp}_/g; s/ZHRN_/${hg_olde}_/g" scripts/install-git-hooks.sh > "$hgo/scripts/install-git-hooks.sh"
grep -q "^${hg_oldp}_guard_revspec()" "$hgo/scripts/install-git-hooks.sh" &&
	! grep -q '^zhrn_guard_revspec()' "$hgo/scripts/install-git-hooks.sh" &&
	ok "HG old core fixture: the base core carries only the old prefix" ||
	bad "HG old core fixture: the base core is not old-prefix"
printf 'seed\n' > "$hgo/seed.txt"
git -C "$hgo" add -A >/dev/null && git -C "$hgo" commit -qm base
hgobase=$(git -C "$hgo" rev-parse HEAD)
cp scripts/install-git-hooks.sh "$hgo/scripts/install-git-hooks.sh"
chmod u+w "$hgo/scripts/install-git-hooks.sh"
gplan "$hgo/.monows/plans/active/p.md" MARKER-HGO-OK
git -C "$hgo" add -A >/dev/null && git -C "$hgo" commit -qm "rename the core"
hgoout=$( cd "$hgo" && ZHRN_BEFORE_SHA="$hgobase" ZHRN_HEAD_SHA="$(git rev-parse HEAD)" bash "$HG" push 2>&1 )
hgorc=$?
[ "$hgorc" -ne 0 ] && printf '%s' "$hgoout" | grep -q 'HOOK-GUARD FAILED CLOSED' &&
	printf '%s' "$hgoout" | grep -q 'no complete ZGUARD-CORE' &&
	ok "HG old core: an old-prefix base core fails closed with a clear message" ||
	bad "HG old core: old-prefix base expected a fail-closed message, got $hgorc (out: $hgoout)"
printf '%s' "$hgoout" | grep -q '== base guard' &&
	bad "HG old core: the old-prefix base core must not run as a guard (out: $hgoout)" ||
	ok "HG old core: the old-prefix base core never runs as a guard"
rm -rf "$hgo"

# S8: the index is what becomes the commit, so the one-active-plan gate reads
# staged blobs. An unstaged second plan is worktree noise, not a claim.
s8=$(mktemp -d)
gfix "$s8"
mkdir -p "$s8/.monows/plans/active"
printf 'one\n' > "$s8/.monows/plans/active/one.md"
git -C "$s8" add -A >/dev/null && git -C "$s8" commit -qm one
printf 'two\n' > "$s8/.monows/plans/active/two.md"
if zhrn_guard_at_most_one_active_plan "$s8" staged 2>/dev/null; then
	ok "S8 an unstaged second plan does not gate the commit"
else
	bad "S8 staged mode must ignore an unstaged worktree file"
fi
if zhrn_guard_at_most_one_active_plan "$s8" 2>/dev/null; then
	bad "S8 worktree mode must still see the second file (advisory)"
else
	ok "S8 worktree mode still reports the second file"
fi
git -C "$s8" add -A >/dev/null
if zhrn_guard_at_most_one_active_plan "$s8" staged 2>/dev/null; then
	bad "S8 two staged plans must reject"
else
	ok "S8 two staged plans rejected"
fi
: > "$s8/.monows/plans/active/two.md"
git -C "$s8" add -A >/dev/null
if zhrn_guard_at_most_one_active_plan "$s8" staged 2>/dev/null; then
	ok "S8 an empty staged second file does not count"
else
	bad "S8 empty staged second file must not reject"
fi
rm -rf "$s8"

# PHASE-DONE: a completed plan whose lifecycle_status: completed must show
# every phase status: done.
pd=$(mktemp -d)
cat > "$pd/all-done.md" <<'EOF'
## Phases and Verification

- phase_slug: alpha
  story_id: X1
  status: done

- phase_slug: beta
  story_id: X2
  status: done

## Current State and Next Action

- lifecycle_status: completed
EOF
if zhrn_guard_completed_plan_phases_done p.md "$pd/all-done.md" 2>/dev/null; then
	ok "PHASE-DONE all phases done + completed accepts"
else
	bad "PHASE-DONE all phases done + completed must accept"
fi

cat > "$pd/mixed.md" <<'EOF'
## Phases and Verification

- phase_slug: alpha
  story_id: X1
  status: checked

- phase_slug: beta
  story_id: X2
  status: done

## Current State and Next Action

- lifecycle_status: completed
EOF
pd_out=$(zhrn_guard_completed_plan_phases_done p.md "$pd/mixed.md" 2>&1)
pd_rc=$?
if [ "$pd_rc" -ne 0 ]; then
	ok "PHASE-DONE mixed statuses under completed rejects"
else
	bad "PHASE-DONE mixed statuses under completed must reject"
fi
printf '%s' "$pd_out" | grep -q "alpha: checked" &&
	ok "PHASE-DONE names the offending phase and its status" ||
	bad "PHASE-DONE must name the offending phase, got: $pd_out"

cat > "$pd/in-progress.md" <<'EOF'
## Phases and Verification

- phase_slug: alpha
  story_id: X1
  status: checked

## Current State and Next Action

- lifecycle_status: in-progress
EOF
if zhrn_guard_completed_plan_phases_done p.md "$pd/in-progress.md" 2>/dev/null; then
	ok "PHASE-DONE non-completed lifecycle is a no-op regardless of phase status"
else
	bad "PHASE-DONE non-completed lifecycle must not reject"
fi
rm -rf "$pd"

# record-check.sh: convenience runner, not the guarantee. Pass/fail keep the
# proof's exit code; timeout → gtimeout → unbounded (stock macOS has neither).
rc_out=$(bash scripts/workflow/record-check.sh -- true 2>&1)
rc=$?
[ "$rc" -eq 0 ] && printf '%s' "$rc_out" | grep -q "PASS" &&
	ok "record-check true exits 0" ||
	bad "record-check true expected 0, got $rc"
rc_out=$(bash scripts/workflow/record-check.sh -- false 2>&1)
rc=$?
[ "$rc" -eq 1 ] &&
	ok "record-check false exits 1" ||
	bad "record-check false expected 1, got $rc"
rc_bin=$(mktemp -d)
ln -s "$(command -v sh)" "$rc_bin/sh"
ln -s "$(command -v tail)" "$rc_bin/tail"
ln -s "$(command -v sed)" "$rc_bin/sed"
rc_out=$(PATH="$rc_bin" /bin/bash scripts/workflow/record-check.sh -- true 2>&1)
rc=$?
[ "$rc" -eq 0 ] && printf '%s' "$rc_out" | grep -q "no timeout/gtimeout" &&
	ok "record-check isolated PATH warns and exits 0" ||
	bad "record-check isolated PATH expected warning+0, got $rc (out: $rc_out)"
rm -rf "$rc_bin"

# R16: install-git-hooks.sh replaces a stale hook of its own, refuses a
# foreign one, and never swallows that refusal.
hk=$(mktemp -d)
gfix "$hk"
hk_install() { ( cd "$hk" && bash "$OLDPWD/scripts/install-git-hooks.sh" "$@" ) >/dev/null 2>&1; }
hk_install && [ -x "$hk/.git/hooks/pre-commit" ] &&
	ok "R16 fresh install creates the pre-commit hook" ||
	bad "R16 fresh install did not create the hook"
hk_want=$(shasum "$hk/.git/hooks/pre-commit" | cut -d' ' -f1)
hk_install && [ "$(shasum "$hk/.git/hooks/pre-commit" | cut -d' ' -f1)" = "$hk_want" ] &&
	ok "R16 re-install over a current hook exits 0 and keeps it" ||
	bad "R16 re-install over a current hook failed"
sed -i.bak 's/zhuards_guard_plans "$plans" "$gbase" "$ghead" "$tmpdir"/zhuards_guard_plans "$plans" staged "$tmpdir"/' "$hk/.git/hooks/pre-commit"
hk_install && [ "$(shasum "$hk/.git/hooks/pre-commit" | cut -d' ' -f1)" = "$hk_want" ] &&
	ok "R16 stale zhrn hook is replaced without --force" ||
	bad "R16 stale zhrn hook was kept"
# A hook that names only the pre-rename source variable is foreign now. The
# old name is assembled at run time so this file holds no pre-rename literal.
hk_olde="ZHAR""NESS"
sed -i.bak "s/^ZHRN_HOOK_SOURCE=/${hk_olde}_HOOK_SOURCE=/" "$hk/.git/hooks/pre-commit"
hk_out=$( cd "$hk" && bash "$OLDPWD/scripts/install-git-hooks.sh" 2>&1 )
hk_rc=$?
[ "$hk_rc" -ne 0 ] && printf '%s' "$hk_out" | grep -q 'a foreign pre-commit hook exists' &&
	ok "R16 a hook from before the rename is refused as foreign" ||
	bad "R16 a hook from before the rename expected a foreign refusal, got $hk_rc (out: $hk_out)"
grep -q "^${hk_olde}_HOOK_SOURCE=" "$hk/.git/hooks/pre-commit" &&
	! grep -q '^ZHRN_HOOK_SOURCE=' "$hk/.git/hooks/pre-commit" &&
	ok "R16 a hook from before the rename is left in place" ||
	bad "R16 a hook from before the rename was modified"
printf '#!/bin/sh\necho foreign\n' > "$hk/.git/hooks/pre-commit"
if hk_install; then
	bad "R16 foreign hook must make the installer exit non-zero"
else
	grep -q '^echo foreign$' "$hk/.git/hooks/pre-commit" &&
		ok "R16 foreign hook is refused and left in place" ||
		bad "R16 foreign hook was modified"
fi
rm -rf "$hk"

# PP: the pre-push hook guards the branch range, as CI does. Commit A lands an
# entry whose proof passes; commit B breaks that proof without touching the
# plan, so each pre-commit accepts. The push must be rejected until it holds.
pp=$(mktemp -d)
git init -q --bare "$pp/remote.git"
mkdir -p "$pp/w/scripts"
gfix "$pp/w"
git -C "$pp/w" symbolic-ref HEAD refs/heads/master
git -C "$pp/w" config core.hooksPath "$pp/w/.git/hooks"
git -C "$pp/w" remote add origin "$pp/remote.git"
cp scripts/install-git-hooks.sh "$pp/w/scripts/"
git -C "$pp/w" add -A >/dev/null && git -C "$pp/w" commit -qm "chore: seed"
git -C "$pp/w" push -q origin master 2>/dev/null
( cd "$pp/w" && bash scripts/install-git-hooks.sh ) >/dev/null 2>&1
[ -x "$pp/w/.git/hooks/pre-push" ] &&
	ok "PP install creates the pre-push hook" ||
	bad "PP install did not create the pre-push hook"
pp_git() { ( cd "$pp/w" && git "$@" ) >/dev/null 2>&1; }
pp_git checkout -qb feat
printf 'x\n' > "$pp/w/flag.txt"
mkdir -p "$pp/w/.monows/plans/active"
cat > "$pp/w/.monows/plans/active/p.md" <<'EOF'
---
lane: normal
---

## Validation

- `2026-09-01T00:00:00Z` — gate, verdict `APPROVED`
  - proof_classes: output, unit, integration
  - `test -f flag.txt`
EOF
addgoal "$pp/w/.monows/plans/active/p.md"
pp_git add -A && pp_git commit -qm "feat: land plan"
pp_git rm -q flag.txt && pp_git commit -qm "fix: drop flag"
[ "$(git -C "$pp/w" rev-list --count master..feat)" = 2 ] &&
	ok "PP pre-commit accepts both commits (the single-commit gap)" ||
	bad "PP fixture expected two accepted commits on feat"
if pp_git push -q origin feat; then
	bad "PP push of a range with a broken proof must be rejected"
else
	git -C "$pp/remote.git" rev-parse -q --verify refs/heads/feat >/dev/null &&
		bad "PP rejected push still updated the remote" ||
		ok "PP push of a range with a broken earlier proof is rejected"
fi
pp_git branch stale HEAD
printf 'x\n' > "$pp/w/flag.txt"
pp_git add -A && pp_git commit -qm "fix: restore flag"
if pp_git push -q origin feat &&
	[ "$(git -C "$pp/remote.git" rev-parse refs/heads/feat)" = "$(git -C "$pp/w" rev-parse HEAD)" ]; then
	ok "PP push passes once the range's proofs hold"
else
	bad "PP push with passing proofs was rejected"
fi
pp_out=$( cd "$pp/w" && git push -q origin stale 2>&1 )
pp_rc=$?
[ "$pp_rc" -ne 0 ] && printf '%s' "$pp_out" | grep -q "not the checked-out HEAD" &&
	ok "PP a plan-carrying ref other than HEAD is rejected, not guessed" ||
	bad "PP a plan-carrying ref other than HEAD must be rejected (rc $pp_rc)"
pp_git branch side master
pp_git push -q origin side &&
	ok "PP a ref with no plan changes pushes from any checkout" ||
	bad "PP a ref with no plan changes was rejected"
rm -rf "$pp"

# FLOOR: entries already committed at the historical floor are exempt, so the
# pre-cutover range whose proofs cannot run at this HEAD is accepted; an
# unresolvable floor appends nothing and changes no behavior.
ftmp=$(mktemp -d)
mkdir -p "$ftmp/repo/.monows/plans/active"
(
	cd "$ftmp/repo" || exit 1
	git init -q .
	git config user.email t@example.com
	git config user.name t
	cat > .monows/plans/active/p.md <<'EOF'
---
status: active
lane: normal
---
## Validation
- `2026-01-01T00:00:00Z` — phase `p1` — verdict: APPROVED — mode: gate
  - proof_classes: output, unit, integration
  - `false`
EOF
	git add -A && git commit -qm floor
	git rev-parse HEAD > "$ftmp/floor"
	cat >> .monows/plans/active/p.md <<'EOF'
- `2026-01-02T00:00:00Z` — phase `p2` — verdict: APPROVED — mode: gate
  - proof_classes: output, unit, integration
  - `false`
EOF
	git add -A && git commit -qm after
)
: > "$ftmp/hashes"
zhrn_guard_historical_floor_hashes "$ftmp/repo" .monows/plans/active/p.md "$ftmp/hashes" "$(cat "$ftmp/floor")"
[ "$(wc -l < "$ftmp/hashes" | tr -d " ")" = 1 ] &&
	ok "FLOOR emits the floor commit's entry hashes" ||
	bad "FLOOR expected 1 hash, got $(wc -l < "$ftmp/hashes")"

: > "$ftmp/hashes2"
zhrn_guard_historical_floor_hashes "$ftmp/repo" .monows/plans/active/p.md "$ftmp/hashes2" deadbeef
[ ! -s "$ftmp/hashes2" ] &&
	ok "FLOOR unresolvable floor appends nothing" ||
	bad "FLOOR unresolvable floor appended $(wc -l < "$ftmp/hashes2") hash(es)"

ftmp2=''   # set only when the range exists; the cleanup below must not trip set -u
if git rev-parse --verify --quiet fe814b4a^{commit} >/dev/null 2>&1 &&
	git rev-parse --verify --quiet 4cd86cf^{commit} >/dev/null 2>&1; then
	ftmp2=$(mktemp -d)
	if zhuards_guard_plans "docs/plans/active/cli-rust-rewrite.md" fe814b4a 4cd86cf "$ftmp2" >/dev/null 2>&1; then
		ok "FLOOR the pre-cutover range is exempt"
	else
		bad "FLOOR the pre-cutover range is still rejected"
	fi
else
	echo "  skip - FLOOR range fe814b4a..4cd86cf not in this checkout"
fi
rm -rf "$ftmp" "$ftmp2"

# SECRETS: staged value-shaped secrets and secret-bearing filenames are
# rejected by file:line and pattern name; the value itself is never printed.
# The key is assembled at runtime so this file never holds a matching literal.
stmp=$(mktemp -d)
git -C "$stmp" init -q
key="AKIA""IOSFODNN7EXAMPLE"
printf 'aws_key = %s\n' "$key" > "$stmp/app.cfg"
printf 'Pass the token in a header.\n' > "$stmp/doc.md"
cred="u:pw"
printf 'DB=postgres://%s@localhost/db\n' "$cred" > "$stmp/.env.example"
git -C "$stmp" add app.cfg doc.md .env.example
out=$(zhrn_guard_staged_secrets "$stmp" 2>&1); rc=$?
[ "$rc" -ne 0 ] && printf '%s' "$out" | grep -q 'app.cfg:1' &&
	ok "SECRETS staged AWS key rejected by file:line" ||
	bad "SECRETS expected rejection naming app.cfg:1, got rc=$rc: $out"
printf '%s' "$out" | grep -q "$key" &&
	bad "SECRETS output leaked the key value" ||
	ok "SECRETS output does not contain the key value"
printf '%s' "$out" | grep -qE 'doc\.md|\.env\.example' &&
	bad "SECRETS false positive on doc prose or an .example file" ||
	ok "SECRETS prose mentioning token and .example files pass"
git -C "$stmp" rm -q --cached app.cfg
zhrn_guard_staged_secrets "$stmp" >/dev/null 2>&1 &&
	ok "SECRETS clean index accepted" ||
	bad "SECRETS clean index rejected"
printf 'X=1\n' > "$stmp/.env"
git -C "$stmp" add .env
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q '\.env' &&
	ok "SECRETS staged .env filename rejected" ||
	bad "SECRETS staged .env not rejected"
git -C "$stmp" rm -q --cached .env
printf '++x\n+++ %s\n' "$key" > "$stmp/plus.txt"
printf 'k=%s\n' "$key" > "$stmp/é.txt"
printf 'bin\000k=%s\n' "$key" > "$stmp/blob.bin"
git -C "$stmp" add plus.txt é.txt blob.bin
out=$(zhrn_guard_staged_secrets "$stmp" 2>&1)
printf '%s' "$out" | grep -q 'plus.txt:2' &&
	ok "SECRETS added line starting ++ scanned with correct line number" ||
	bad "SECRETS ++ line missed or misnumbered: $out"
printf '%s' "$out" | grep -q 'é.txt:1' &&
	ok "SECRETS non-ASCII path scanned" ||
	bad "SECRETS non-ASCII path missed: $out"
printf '%s' "$out" | grep -q 'blob.bin:1' &&
	ok "SECRETS binary blob scanned" ||
	bad "SECRETS binary blob missed: $out"
git -C "$stmp" rm -q --cached plus.txt é.txt blob.bin
printf 'k=%s\n' "$key" > "$stmp/cfg.example"
git -C "$stmp" add cfg.example
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q 'cfg.example:1' &&
	ok "SECRETS .example still rejects an AWS key" ||
	bad "SECRETS .example exemption let an AWS key through"
git -C "$stmp" rm -q --cached cfg.example
printf 'k=%s\n' "$key" > "$stmp/err.cfg"
git -C "$stmp" add err.cfg
git -C "$stmp" config diff.algorithm nosuch
zhrn_guard_staged_secrets "$stmp" >/dev/null 2>&1 &&
	bad "SECRETS invalid diff.algorithm made the guard fail open" ||
	ok "SECRETS git error (invalid diff.algorithm) fails closed"
git -C "$stmp" config --unset diff.algorithm
git -C "$stmp" config diff.orderFile "$stmp/nosuch-order"
zhrn_guard_staged_secrets "$stmp" >/dev/null 2>&1 &&
	bad "SECRETS missing diff.orderFile made the guard fail open" ||
	ok "SECRETS git error (missing diff.orderFile) fails closed"
git -C "$stmp" config --unset diff.orderFile
git -C "$stmp" rm -q --cached err.cfg
printf '1\n2\n3\n4\n5\n6\n7\n' > "$stmp/ctx.txt"
git -C "$stmp" add ctx.txt
git -C "$stmp" -c user.name=t -c user.email=t@t commit -qm ctx
printf '1\nX\n3\n4\n5\n6\nk=%s\n' "$key" > "$stmp/ctx.txt"
git -C "$stmp" add ctx.txt
printf '*.txt diff=hide\n' > "$stmp/.git/info/attributes"
git -C "$stmp" config diff.interHunkContext 10
git -C "$stmp" config diff.hide.textconv 'sed s/AKIA/XXXX/'
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q 'ctx.txt:7' &&
	ok "SECRETS ignores textconv and interHunkContext; line number exact" ||
	bad "SECRETS textconv/interHunkContext hid or misnumbered the key"
git -C "$stmp" reset -q ctx.txt; rm -f "$stmp/.git/info/attributes"
ln -s ctx.txt "$stmp/link"
git -C "$stmp" add link
git -C "$stmp" -c user.name=t -c user.email=t@t commit -qm link
rm "$stmp/link"; printf 'k=%s\n' "$key" > "$stmp/link"
git -C "$stmp" add link
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q 'link:1' &&
	ok "SECRETS symlink replaced by a file (type change) scanned" ||
	bad "SECRETS type change bypassed the scan"
git -C "$stmp" reset -q link
printf 'k=%s\n' "$key" > "$stmp/:(literal)magic.cfg"
git -C "$stmp" add -- ":(literal):(literal)magic.cfg"
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q 'magic.cfg:1' &&
	ok "SECRETS filename with pathspec magic scanned literally" ||
	bad "SECRETS pathspec-magic filename bypassed the scan"
printf 'a\n' > "$stmp/old.txt"
git -C "$stmp" add old.txt
git -C "$stmp" -c user.name=t -c user.email=t@t commit -qm base
git -C "$stmp" mv old.txt new.txt
printf 'k=%s\n' "$key" >> "$stmp/new.txt"
git -C "$stmp" add new.txt
zhrn_guard_staged_secrets "$stmp" 2>&1 | grep -q 'new.txt:2' &&
	ok "SECRETS renamed file scanned at its new path" ||
	bad "SECRETS renamed file missed"
rm -rf "$stmp"

# STALE: the installed pre-commit wrapper compares itself with its template
# (failures.md, 2026-09-16). An edited install must block with a re-install hint.
st=$(mktemp -d)
mkdir -p "$st/scripts"
gfix "$st"
git -C "$st" config core.hooksPath "$st/.git/hooks"
cp scripts/install-git-hooks.sh "$st/scripts/"
( cd "$st" && bash scripts/install-git-hooks.sh ) >/dev/null 2>&1
printf 'x\n' > "$st/a.txt"
( cd "$st" && git add -A && git commit -qm "chore: seed" ) >/dev/null 2>&1 &&
	ok "STALE a current wrapper commits" ||
	bad "STALE a current wrapper was rejected"
printf '# local edit\n' >> "$st/.git/hooks/pre-commit"
printf 'y\n' > "$st/a.txt"
st_out=$( cd "$st" && git commit -qam "chore: edit" 2>&1 )
st_rc=$?
[ "$st_rc" -ne 0 ] && printf '%s' "$st_out" | grep -q "install-git-hooks.sh --force" &&
	ok "STALE an edited wrapper is rejected with the re-install command" ||
	bad "STALE an edited wrapper must be rejected (rc $st_rc)"
rm -rf "$st"

# R6 LANE-RAISE: a diff touching an always-review path raises the declared
# lane to high-risk, so R3/R4 judge it as high-risk (check-risk.md).
lr=$(mktemp -d)
printf '# x\n\n## Unattended Shipping\n\n- Always-review paths: tools/hooks/**, scripts/ci/**\n' > "$lr/AGENTS.md"
l=$(printf '%s\n' docs/a.md .github/workflows/ci.yml | zhrn_effective_lane normal "$lr/AGENTS.md")
[ "$l" = "high-risk" ] && ok "R6 CI workflow raises normal to high-risk" ||
	bad "R6 CI workflow expected high-risk, got '$l'"
l=$(printf '%s\n' scripts/ci/test-guards.sh | zhrn_effective_lane tiny "$lr/AGENTS.md")
[ "$l" = "high-risk" ] && ok "R6 AGENTS.md always-review glob raises tiny" ||
	bad "R6 AGENTS.md glob expected high-risk, got '$l'"
l=$(printf '%s\n' cli/Cargo.lock | zhrn_effective_lane normal "$lr/none.md")
[ "$l" = "high-risk" ] && ok "R6 lockfile raises without AGENTS.md" ||
	bad "R6 lockfile expected high-risk, got '$l'"
l=$(printf '%s\n' docs/a.md skills/x/SKILL.md | zhrn_effective_lane normal "$lr/AGENTS.md")
[ "$l" = "normal" ] && ok "R6 docs-only diff keeps declared lane" ||
	bad "R6 docs-only expected normal, got '$l'"
l=$(printf '' | zhrn_effective_lane "" "$lr/AGENTS.md")
[ -z "$l" ] && ok "R6 no lane stays no lane" ||
	bad "R6 no lane expected empty, got '$l'"
printf -- '- Always-review paths: a/**\n- Always-review paths: b/**\n' > "$lr/two.md"
l=$(printf '%s\n' b/x | zhrn_effective_lane normal "$lr/two.md")
[ "$l" = "high-risk" ] && ok "R6 a second Always-review paths line counts" ||
	bad "R6 second policy line expected high-risk, got '$l'"
l=$(printf '%s\n' db/schema.sql | zhrn_effective_lane normal "$lr/none.md")
[ "$l" = "high-risk" ] && ok "R6 schema file raises" || bad "R6 schema expected high-risk, got '$l'"
rm -rf "$lr"

# R6 end to end: the guard itself, on a real revspec range, judges a normal-lane
# same-session APPROVED entry at the raised lane (R3 rejects) and keeps the
# declared lane for a docs-only diff (accepts).
r6case() {                                  # <extra-path> -> guard rc
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active docs && cp "$tmp/r6-old.md" .monows/plans/active/p.md &&
			printf '# x\n' > AGENTS.md && git add -A && git commit -qm base &&
			cp "$tmp/r6-new.md" .monows/plans/active/p.md && mkdir -p "$(dirname "$1")" && printf 'y\n' >> "$1" && git add -A &&
			mkdir g && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
printf -- '---\nlane: normal\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n' > "$tmp/r6-old.md"
printf -- '---\nlane: normal\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n\n- `2026-10-29T00:00:00Z` — phase `main` — verdict: APPROVED — mode: gate\n  - `test -d .`\n  - proof_classes: output, unit\n  - judge: same-session\n' > "$tmp/r6-new.md"
r6case .github/workflows/ci.yml && bad "R6 guard must reject a same-session entry once a CI path raises the lane" ||
	ok "R6 guard rejects a raised-lane same-session entry end to end"
r6case docs/a.md && ok "R6 guard accepts the same entry on a docs-only diff" ||
	bad "R6 guard must accept a docs-only normal-lane entry"
r6case AGENTS.md && bad "R6 guard must raise when the commit edits AGENTS.md itself" ||
	ok "R6 an AGENTS.md edit raises the lane"
# Branch history: a CI change committed earlier on the branch still raises a
# commit that only stages docs. Fail closed: no default-branch ref resolves.
r6branch() {                                # <default-branch> -> guard rc
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active docs .github && cp "$tmp/r6-old.md" .monows/plans/active/p.md &&
			git add -A && git commit -qm base && git checkout -qb feat &&
			printf 'y\n' > .github/ci.yml && git add -A && git commit -qm ci &&
			cp "$tmp/r6-new.md" .monows/plans/active/p.md && printf 'y\n' > docs/a.md && git add -A &&
			mkdir g && ZHRN_DEFAULT_BRANCH="$1" zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
r6branch master && bad "R6 an earlier branch commit on a CI path must raise a docs-only commit" ||
	ok "R6 branch history since the default branch raises the lane"
r6branch no-such-ref && bad "R6 must fail closed to high-risk when no default branch resolves" ||
	ok "R6 fails closed when no range resolves"

# R7 HOLLOW-PROOF (issue #211): a proof that cannot fail is rejected.
for c in 'true' ':' 'exit 0' '/bin/true' 'echo ok' 'printf done && true' 'echo a; exit'; do
	zhrn_proof_is_trivial "$c" && ok "R7 trivial: $c" || bad "R7 must call '$c' trivial"
done
for c in 'false' 'test -d .' 'echo x | grep -q x' 'echo a && false' 'cd cli && cargo test' 'truecheck'; do
	zhrn_proof_is_trivial "$c" && bad "R7 must not call '$c' trivial" || ok "R7 real: $c"
done
zhrn_proof_runs_cargo_test 'cd cli && cargo test --test x' && ok "R7 sees cargo test" ||
	bad "R7 must see a cargo test proof"
zhrn_proof_runs_cargo_test 'cargo testx; mycargo test' && bad "R7 must not see cargo test in 'cargo testx; mycargo test'" ||
	ok "R7 ignores lookalike commands"
n=$(zhrn_cargo_tests_passed 'test result: ok. 2 passed; 0 failed; 0 ignored
running 0 tests
test result: ok. 0 passed; 0 failed; 0 ignored')
[ "$n" = 2 ] && ok "R7 sums libtest passes across summaries" || bad "R7 expected 2 passed, got '$n'"

r7entry() { # <proof> -> plan file with one new APPROVED entry
	printf -- '---\nlane: normal\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n\n- `2026-11-07T00:00:00Z` — gate verdict `APPROVED`\n  - proof_classes: output, unit, integration\n  - `%s`\n' "$1" > "$tmp/r7-new.md"
}
printf -- '---\nlane: normal\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n' > "$tmp/r7-old.md"
r7entry true
r7out=$(zhrn_guard_entries_of_file p.md "$tmp/r7-old.md" "$tmp/r7-new.md" 2>&1) &&
	bad "R7 an entry citing \`true\` must be rejected" ||
	{ printf '%s' "$r7out" | grep -q "R7 HOLLOW-PROOF" && ok "R7 an entry citing \`true\` is rejected" ||
		bad "R7 \`true\` rejected for the wrong reason: $r7out"; }

# A fake cargo stands in for libtest so the fixture never builds Rust.
mkdir -p "$tmp/bin"
printf '#!/bin/sh\necho "running ${FAKE_PASSED} tests"\necho "test result: ok. ${FAKE_PASSED} passed; 0 failed; 0 ignored"\n' > "$tmp/bin/cargo"
chmod +x "$tmp/bin/cargo"
r7entry 'cargo test no_such_filter'
PATH="$tmp/bin:$PATH" FAKE_PASSED=0 zhrn_guard_entries_of_file p.md "$tmp/r7-old.md" "$tmp/r7-new.md" >/dev/null 2>&1 &&
	bad "R7 a cargo test proof that passed 0 tests must be rejected" ||
	ok "R7 a cargo test proof that passed 0 tests is rejected"
PATH="$tmp/bin:$PATH" FAKE_PASSED=3 zhrn_guard_entries_of_file p.md "$tmp/r7-old.md" "$tmp/r7-new.md" >/dev/null 2>&1 &&
	ok "R7 a cargo test proof that passed tests is accepted" ||
	bad "R7 a cargo test proof that passed 3 tests must be accepted"

# Hollow tests: the range adds a #[test] with an empty body. End to end on the
# staged range, like the pre-commit hook; the proof itself passes 1 test.
r7range() { # <rust-source> -> guard rc
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active src && cp "$tmp/r7-old.md" .monows/plans/active/p.md &&
			printf 'pub fn f() -> u8 { 1 }\n' > src/lib.rs && git add -A && git commit -qm base &&
			cp "$tmp/r7-new.md" .monows/plans/active/p.md && printf '%s\n' "$1" >> src/lib.rs && git add -A &&
			mkdir g && PATH="$tmp/bin:$PATH" FAKE_PASSED=1 ZHRN_DEFAULT_BRANCH=master \
			zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
r7entry 'cargo test audit_hollow'
r7range '#[test]
fn audit_hollow_always_passes() {}' && bad "R7 a cargo filter matching only an empty new test must be rejected" ||
	ok "R7 a cargo filter matching only an empty new test is rejected"
r7range '#[cfg(test)]
mod t {
    #[tokio::test]
    #[allow(dead_code)]
    async fn audit_hollow_two() {
        // nothing here
    }
}' && bad "R7 a multi-line comment-only async test must be rejected" ||
	ok "R7 a multi-line comment-only async test is rejected"
r7range '#[test]
fn audit_real() {
    assert_eq!(crate::f(), 1);
}' && ok "R7 a new test with a real body is accepted" ||
	bad "R7 a new test with a real body must be accepted"
r7range '#[test]
fn audit_real_inline() { assert_eq!(crate::f(), 1); }' && ok "R7 a one-line test with a body is accepted" ||
	bad "R7 a one-line test with a body must be accepted"

# R7 for Bun tests (Q4/Q5/Q18): every staged range that adds a test()/it()
# with no real assertion is rejected, plan or no plan. The checker parses with
# the TypeScript compiler from cli/node_modules (symlinked into each fixture);
# ZHRN_TEST_TS_ROOT names another dir holding node_modules/typescript.
r7repo=$PWD
r7ts=""
for c in "${ZHRN_TEST_TS_ROOT:-}" "$r7repo/cli" "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/cli"; do
	[ -n "$c" ] && [ -f "$c/node_modules/typescript/package.json" ] && { r7ts=$c; break; }
done
r7bun() { # <new body of tests/a.test.ts, or - to edit only src.ts> [<base body>] [nochecker] -> guard rc; output in $r7bunout
	local d rc
	d=$(mktemp -d)
	r7bunout=$(
		cd "$d" && gfix "$d" && mkdir -p cli tests scripts/workflow && printf 'node_modules\n' > .gitignore &&
			ln -s "$r7ts/node_modules" cli/node_modules && printf 'export const x = 1;\n' > src.ts &&
			{ [ "${3:-}" = nochecker ] || cp "$r7repo/scripts/workflow/bun-hollow-tests.ts" scripts/workflow/; } &&
			{ [ -z "${2:-}" ] || printf '%s\n' "$2" > tests/a.test.ts; } &&
			git add -A && git commit -qm base &&
			if [ "$1" = "-" ]; then printf 'export const x = 2;\n' > src.ts; else printf '%s\n' "$1" > tests/a.test.ts; fi &&
			git add -A && zhrn_guard_bun_hollow_tests HEAD : 2>&1
	)
	rc=$?
	rm -rf "$d"
	return $rc
}
r7bun_rejects() { # <label> <body> [<base>]
	if r7bun "$2" "${3:-}"; then bad "R7 bun: $1 must be rejected"
	else printf '%s' "$r7bunout" | grep -q "R7 HOLLOW-PROOF GUARD REJECTED" &&
		printf '%s' "$r7bunout" | grep -qE 'tests/a\.test\.ts:[0-9]+: .* - (callback holds no|no inline callback)' && ok "R7 bun: $1 is rejected" ||
		bad "R7 bun: $1 rejected for the wrong reason: $r7bunout"; fi
}
r7bun_accepts() { # <label> <body> [<base>]
	r7bun "$2" "${3:-}" && ok "R7 bun: $1 is accepted" || bad "R7 bun: $1 must be accepted: $r7bunout"
}
if ! command -v bun >/dev/null 2>&1 || [ -z "$r7ts" ]; then
	echo "  SKIP - R7 bun fixtures: bun or node_modules/typescript is missing (cd cli && bun install); the Bun rule is NOT tested here"
else
	echo "  info - R7 bun fixtures parse with typescript $(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$r7ts/node_modules/typescript/package.json" | head -1)"
	BT='import { test, it, expect, describe } from "bun:test";'
	r7bun_rejects "an empty body" "$BT
test(\"hollow\", () => {});"
	r7bun_rejects "a bare expect(x)" "$BT
test(\"bare\", () => { expect(1); });"
	r7bun_rejects "a body with no expect" "$BT
test(\"helper\", async () => { const v = await Promise.resolve(1); check(v); });"
	r7bun_rejects "an uncalled matcher" "$BT
test(\"uncalled\", () => { expect(1).toBe; });"
	r7bun_rejects "expect.assertions(0)" "$BT
test(\"zero\", () => { expect.assertions(0); });"
	r7bun_rejects "a callback passed by name" "$BT
test(\"named\", runCase);"
	r7bun_rejects "a hollow it()" "$BT
describe(\"d\", () => { it(\"hollow\", () => {}); });"
	r7bun_rejects "a hollow test.skip" "$BT
test.skip(\"s\", () => {});"
	r7bun_rejects "a hollow test.only" "$BT
test.only(\"o\", () => {});"
	r7bun_rejects "a hollow test.each" "$BT
test.each([1, 2])(\"e %p\", (n) => { void n; });"
	r7bun_rejects "a hollow test.skip.each" "$BT
test.skip.each([1])(\"se %p\", () => {});"
	r7bun_rejects "a hollow test.if" "$BT
test.if(true)(\"if\", () => {});"
	r7bun_rejects "a hollow tagged-template test.each" "$BT
test.each\`
  a
  \${1}
\`(\"tagged \$a\", () => {});"
	r7bun_accepts ".todo forms are ignored" "$BT
test.todo(\"later\");
test.todo(\"later with fn\", () => {});"
	r7bun_accepts "expect(x).toBe(1)" "$BT
test(\"real\", () => { expect(1).toBe(1); });"
	r7bun_accepts "a concise arrow and .not" "$BT
test(\"concise\", () => expect(1).not.toBe(2));"
	r7bun_accepts "expect.assertions(1)" "$BT
test(\"count\", () => { expect.assertions(1); });"
	r7bun_accepts "expect.hasAssertions()" "$BT
test(\"has\", () => { expect.hasAssertions(); });"
	r7bun_accepts "resolves and rejects" "$BT
test(\"res\", async () => { await expect(Promise.resolve(1)).resolves.toBe(1); });
it(\"rej\", async () => { await expect(Promise.reject(new Error(\"x\"))).rejects.toThrow(\"x\"); });"
	r7bun_accepts "an assertion in a nested callback, with .each" "$BT
test.each([[1]])(\"nested %p\", (n) => { for (const v of [n]) [v].forEach((w) => { expect(w).toEqual(1); }); });"
	r7bun_accepts "a pre-existing hollow test beside an unrelated edit" "$BT
test(\"old hollow\", () => {});
test(\"new real\", () => { expect(2).toBe(2); });" "$BT
test(\"old hollow\", () => {});"
	r7bun_rejects "a new hollow test beside a pre-existing one" "$BT
test(\"old hollow\", () => {});
test(\"new hollow\", () => {});" "$BT
test(\"old hollow\", () => {});"
	# A committed range (pre-push / CI shape): <base> <sha> instead of the index.
	r7c=$(mktemp -d)
	r7cout=$(
		cd "$r7c" && gfix "$r7c" && mkdir -p cli tests scripts/workflow && printf 'node_modules\n' > .gitignore &&
			ln -s "$r7ts/node_modules" cli/node_modules && cp "$r7repo/scripts/workflow/bun-hollow-tests.ts" scripts/workflow/ &&
			git add -A && git commit -qm base && printf '%s\n' "$BT" 'it("hollow", () => {});' > tests/b_spec.tsx &&
			git add -A && git commit -qm hollow && zhrn_guard_bun_hollow_tests HEAD~1 HEAD 2>&1
	) && bad "R7 bun: a committed range adding a hollow test must be rejected" ||
		{ printf '%s' "$r7cout" | grep -q "tests/b_spec.tsx:2: " && ok "R7 bun: a committed range adding a hollow test is rejected" ||
			bad "R7 bun: committed range rejected for the wrong reason: $r7cout"; }
	rm -rf "$r7c"
	r7bun - && ok "R7 bun: a range that adds no test is unaffected" ||
		bad "R7 bun: a range that adds no test must pass: $r7bunout"
	if r7bun "$BT
test(\"hollow\", () => {});" "" nochecker; then bad "R7 bun: a test range without the checker must fail closed"
	else printf '%s' "$r7bunout" | grep -q "FAILED CLOSED" && ok "R7 bun: a test range without the checker fails closed" ||
		bad "R7 bun: missing checker rejected for the wrong reason: $r7bunout"; fi
	# End to end: the installed pre-commit hook rejects a hollow test with no plan in the commit.
	bh=$(mktemp -d)
	gfix "$bh"
	git -C "$bh" config core.hooksPath "$bh/.git/hooks"
	mkdir -p "$bh/scripts/workflow" "$bh/cli" "$bh/tests"
	cp scripts/install-git-hooks.sh "$bh/scripts/"
	cp scripts/workflow/bun-hollow-tests.ts "$bh/scripts/workflow/"
	ln -s "$r7ts/node_modules" "$bh/cli/node_modules"
	printf 'node_modules\n' > "$bh/.gitignore"
	( cd "$bh" && bash scripts/install-git-hooks.sh && git add -A && git commit -qm "chore: seed" ) >/dev/null 2>&1
	printf '%s\n' "$BT" 'test("hollow", () => {});' > "$bh/tests/a.test.ts"
	bh_out=$( cd "$bh" && git add -A && git commit -qm "test: hollow" 2>&1 ) &&
		bad "R7 bun: the pre-commit hook must reject a hollow test with no plan" ||
		{ printf '%s' "$bh_out" | grep -q "R7 HOLLOW-PROOF GUARD REJECTED" &&
			ok "R7 bun: the pre-commit hook rejects a hollow test with no plan" ||
			bad "R7 bun: pre-commit rejected for the wrong reason: $bh_out"; }
	printf '%s\n' "$BT" 'test("real", () => { expect(1).toBe(1); });' > "$bh/tests/a.test.ts"
	( cd "$bh" && git add -A && git commit -qm "test: real" ) >/dev/null 2>&1 &&
		ok "R7 bun: the pre-commit hook accepts a real test" ||
		bad "R7 bun: the pre-commit hook must accept a real test"
	rm -rf "$bh"
	# Pre-push and CI hook-guard run the Bun guard over the pushed range too,
	# whether or not the range touches a plan.
	bp=$(mktemp -d)
	git init -q --bare "$bp/remote.git"
	mkdir -p "$bp/w"
	gfix "$bp/w"
	git -C "$bp/w" symbolic-ref HEAD refs/heads/master
	git -C "$bp/w" config core.hooksPath "$bp/w/.git/hooks"
	git -C "$bp/w" remote add origin "$bp/remote.git"
	mkdir -p "$bp/w/scripts/workflow" "$bp/w/cli" "$bp/w/tests"
	cp scripts/install-git-hooks.sh "$bp/w/scripts/"
	cp scripts/workflow/bun-hollow-tests.ts "$bp/w/scripts/workflow/"
	ln -s "$r7ts/node_modules" "$bp/w/cli/node_modules"
	printf 'node_modules\n' > "$bp/w/.gitignore"
	( cd "$bp/w" && git add -A && git commit -qm "chore: seed" && git push -q origin master &&
		bash scripts/install-git-hooks.sh ) >/dev/null 2>&1
	bpseed=$(git -C "$bp/w" rev-parse HEAD)
	git -C "$bp/w" checkout -qb feat
	printf '%s\n' "$BT" 'test("hollow", () => {});' > "$bp/w/tests/a.test.ts"
	( cd "$bp/w" && git add -A && git commit -qm "test: hollow" --no-verify ) >/dev/null 2>&1
	bp_out=$( cd "$bp/w" && git push -q origin feat 2>&1 ) &&
		bad "R7 bun: pre-push must reject a range adding a hollow test" ||
		{ printf '%s' "$bp_out" | grep -q "R7 HOLLOW-PROOF GUARD REJECTED" &&
			! git -C "$bp/remote.git" rev-parse -q --verify refs/heads/feat >/dev/null &&
			ok "R7 bun: pre-push rejects a range adding a hollow test" ||
			bad "R7 bun: pre-push rejected for the wrong reason: $bp_out"; }
	bg_out=$( cd "$bp/w" && ZHRN_BEFORE_SHA="$bpseed" ZHRN_HEAD_SHA="$(git rev-parse HEAD)" bash "$HG" push 2>&1 ) &&
		bad "R7 bun: CI hook-guard must reject a range adding a hollow test" ||
		{ printf '%s' "$bg_out" | grep -q "R7 HOLLOW-PROOF GUARD REJECTED" &&
			ok "R7 bun: CI hook-guard rejects a range adding a hollow test" ||
			bad "R7 bun: CI hook-guard rejected for the wrong reason: $bg_out"; }
	printf '%s\n' "$BT" 'test("real", () => { expect(1).toBe(1); });' > "$bp/w/tests/a.test.ts"
	( cd "$bp/w" && git add -A && git commit -qm "test: real" ) >/dev/null 2>&1
	( cd "$bp/w" && ZHRN_BEFORE_SHA="$bpseed" ZHRN_HEAD_SHA="$(git rev-parse HEAD)" bash "$HG" push ) >/dev/null 2>&1 &&
		( cd "$bp/w" && git push -q origin feat ) >/dev/null 2>&1 &&
		ok "R7 bun: pre-push and CI hook-guard accept a range whose tests assert" ||
		bad "R7 bun: a range whose tests assert must pass pre-push and CI hook-guard"
	rm -rf "$bp"
fi

# R8 JUDGE-ID (issue #214): a high-risk or full verdict names its judge model
# from the base revision's models.json `judges` and the commit it judged, which
# must lie in the range. Without a range only presence and shape are checked.
r8entry() { # <lane> <mode> <judge_model-line> <judged_sha-line> -> $tmp/r8-new.md
	printf -- '---\nlane: %s\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n\n- `2026-11-09T00:00:00Z` — phase `main` — verdict: APPROVED — mode: %s\n  - `test -d .`\n  - proof_classes: output, unit, integration\n  - judge: independent\n%b%b' \
		"$1" "$2" "$3" "$4" > "$tmp/r8-new.md"
}
printf -- '---\nlane: high-risk\n---\n\n## Goal\n- outcome: fixture\n- success_signal: fixture\n- authority: fixture\n\n## Validation\n' > "$tmp/r8-old.md"
r8entry high-risk gate '' '  - judged_sha: 0123abcd\n'
r8out=$(zhrn_guard_entries_of_file p.md "$tmp/r8-old.md" "$tmp/r8-new.md" 2>&1) &&
	bad "R8 a high-risk verdict without judge_model must be rejected" ||
	{ printf '%s' "$r8out" | grep -q "R8 JUDGE-ID" && printf '%s' "$r8out" | grep -q "no \`judge_model:\`" &&
		ok "R8 a high-risk verdict without judge_model is rejected" ||
		bad "R8 missing judge_model rejected for the wrong reason: $r8out"; }
r8entry normal full '  - judge_model: fable\n' ''
r8out=$(zhrn_guard_entries_of_file p.md "$tmp/r8-old.md" "$tmp/r8-new.md" 2>&1) &&
	bad "R8 a mode-full verdict without judged_sha must be rejected" ||
	{ printf '%s' "$r8out" | grep -q "no \`judged_sha:\`" && ok "R8 a mode-full verdict without judged_sha is rejected" ||
		bad "R8 missing judged_sha rejected for the wrong reason: $r8out"; }
r8entry normal gate '' ''
zhrn_guard_entries_of_file p.md "$tmp/r8-old.md" "$tmp/r8-new.md" >/dev/null 2>&1 &&
	ok "R8 a normal-lane gate verdict needs no judge fields" ||
	bad "R8 must not demand judge fields on a normal-lane gate verdict"

# End to end on a staged range: master c0 -> c1 (models.json judges fable,
# opus), a side branch, and a feature commit W. The range is merge-base..HEAD.
r8range() { # <judge_model> <judged_sha: base|work|old|side|head-of-master> -> guard rc
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active && printf 'c0\n' > a.txt && git add -A && git commit -qm c0 &&
			old=$(git rev-parse HEAD) &&
			printf '{\n  "judges": ["fable", "opus"]\n}\n' > models.json &&
			cp "$tmp/r8-old.md" .monows/plans/active/p.md && git add -A && git commit -qm c1 &&
			base=$(git rev-parse HEAD) &&
			git checkout -qb side && printf 's\n' > s.txt && git add -A && git commit -qm side &&
			side=$(git rev-parse HEAD) && git checkout -q master && git checkout -qb feat &&
			printf 'w\n' > w.txt && git add -A && git commit -qm work && work=$(git rev-parse HEAD) &&
			case "$2" in base) s=$base ;; work) s=$work ;; old) s=$old ;; side) s=$side ;; esac &&
			r8entry high-risk gate "  - judge_model: $1\n" "  - judged_sha: $s\n" &&
			cp "$tmp/r8-new.md" .monows/plans/active/p.md && git add -A &&
			mkdir g && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g" &&
			git commit -qm entry && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md "$base" HEAD "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
r8range claude-fable-5-1 work && ok "R8 an allowlisted model judging a commit in range is accepted (staged and committed)" ||
	bad "R8 claude-fable-5-1 judging the work commit must be accepted"
r8range opus base && ok "R8 the range's lower bound is a valid judged_sha" ||
	bad "R8 judged_sha at the merge-base must be accepted"
r8range claude-haiku-4-5 work && bad "R8 a model outside models.json judges must be rejected" ||
	ok "R8 a non-allowlisted judge_model is rejected"
r8range claude-fable-x work && bad "R8 a lookalike model name must be rejected" ||
	ok "R8 a lookalike judge_model is rejected"
r8range fable old && bad "R8 a judged_sha older than the range must be rejected" ||
	ok "R8 a judged_sha before the range is rejected"
r8range fable side && bad "R8 a judged_sha off the branch must be rejected" ||
	ok "R8 a judged_sha not reachable from HEAD is rejected"

# A rebase rewrites the judged commit. The verdict carries over when a commit
# in the range has the judged commit's `git patch-id` (autopilot.md); a changed
# patch, or a judged object this clone does not have, still rejects.
r8rebase() { # <same|diff|absent> -> PR-range guard rc after master moves on
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active && printf 'c0\n' > a.txt && git add -A && git commit -qm c0 &&
			printf '{\n  "judges": ["fable", "opus"]\n}\n' > models.json &&
			cp "$tmp/r8-old.md" .monows/plans/active/p.md && git add -A && git commit -qm c1 &&
			git checkout -qb feat && printf 'w\n' > w.txt && git add -A && git commit -qm work &&
			s=$(git rev-parse HEAD) &&
			if [ "$1" = absent ]; then s=0123456789abcdef0123456789abcdef01234567; fi &&
			r8entry high-risk gate "  - judge_model: fable\n" "  - judged_sha: $s\n" &&
			cp "$tmp/r8-new.md" .monows/plans/active/p.md && git add -A && git commit -qm entry &&
			git checkout -q master && printf 'm\n' > m.txt && git add -A && git commit -qm c2 &&
			git checkout -q feat && git rebase -q master &&
			if [ "$1" = diff ]; then
				e=$(git rev-parse HEAD) && git reset -q --hard master &&
					printf 'w2\n' > w.txt && git add -A && git commit -qm work && git cherry-pick "$e"
			fi &&
			mb=$(git merge-base master HEAD) && mkdir g &&
			ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md "$mb" HEAD "$d/g"
	) > "$tmp/r8rebase.out" 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
r8rebase same && ok "R8 a judged_sha rebased with an unchanged patch-id is accepted" ||
	bad "R8 a rebased judged_sha with the same patch-id must be accepted: $(tail -3 "$tmp/r8rebase.out")"
r8rebase diff && bad "R8 a judged_sha whose patch changed in the rebase must be rejected" ||
	{ grep -q "is not in the range" "$tmp/r8rebase.out" &&
		ok "R8 a judged_sha whose patch-id no longer appears in the range is rejected" ||
		bad "R8 changed patch rejected for the wrong reason: $(tail -3 "$tmp/r8rebase.out")"; }
r8rebase absent && bad "R8 a judged_sha this clone does not have must be rejected" ||
	{ grep -q "is not in the range" "$tmp/r8rebase.out" && ok "R8 an absent judged_sha object is rejected" ||
		bad "R8 absent judged_sha rejected for the wrong reason: $(tail -3 "$tmp/r8rebase.out")"; }

# R8 MERGE: a merge commit carries entries the other parent already committed
# and guarded there. At pre-commit the MERGE_HEAD copy of the plan is old side,
# so those entries are neither judged nor re-executed again; an entry written
# into the merge itself is still judged. Through hook-guard.sh the PR range
# starts at the merge-base, which holds the merged-in entries already; in this
# fixture the push range re-judges them and finds their judged commit inside
# BEFORE..HEAD.
r8m_entry() { # <stamp> <judged_sha> <proof> -> one Validation entry
	printf -- '- `%s` — phase `main` — verdict: APPROVED — mode: gate\n  - `%s`\n  - proof_classes: output, unit, integration\n  - judge: independent\n  - judge_model: fable\n  - judged_sha: %s\n' "$1" "$3" "$2"
}
r8merge() { # <a|b> -> $tmp/r8m-<case>.{staged,pr,push}.{out,rc}
	local d c="$1" inst="$PWD/scripts/install-git-hooks.sh" k
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			git config commit.gpgsign false && git config core.hooksPath /dev/null &&
			printf 'c0\n' > a.txt && git add -A && git commit -qm c0 && old=$(git rev-parse HEAD) &&
			mkdir -p scripts .monows/plans/active && cp "$inst" scripts/install-git-hooks.sh &&
			chmod u+w scripts/install-git-hooks.sh &&
			printf '{\n  "judges": ["fable", "opus"]\n}\n' > models.json &&
			cp "$tmp/r8-old.md" .monows/plans/active/p.md && git add -A && git commit -qm c1 &&
			git checkout -qb feat && printf 'w\n' > w.txt && git add -A && git commit -qm work &&
			feat=$(git rev-parse HEAD) && git checkout -q master &&
			printf 'm\n' > m.txt && git add -A && git commit -qm judged && j=$(git rev-parse HEAD) &&
			{ printf '\n'; r8m_entry 2026-11-10T00:00Z "$j" 'test -f m.txt'; } >> .monows/plans/active/p.md &&
			git add -A && git commit -qm entry && git checkout -q feat &&
			git merge -q --no-commit --no-ff master >/dev/null &&
			if [ "$c" = b ]; then
				{ printf '\n'; r8m_entry 2026-11-11T00:00Z "$old" 'test -d .'; } >> .monows/plans/active/p.md &&
					git add -A
			elif [ "$c" = c ]; then
				{ printf '\n'; r8m_entry 2026-11-12T00:00Z "$feat" 'test -f w.txt'; } >> .monows/plans/active/p.md &&
					git add -A
			fi &&
			{ mkdir g && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g"; } \
				> "$tmp/r8m-$c.staged.out" 2>&1
		echo $? > "$tmp/r8m-$c.staged.rc"
		git commit -q --no-edit && h=$(git rev-parse HEAD) &&
			ZHRN_DEFAULT_BRANCH=master ZHRN_BASE_REF=master ZHRN_HEAD_SHA="$h" \
				bash "$HG" pr > "$tmp/r8m-$c.pr.out" 2>&1
		echo $? > "$tmp/r8m-$c.pr.rc"
		ZHRN_DEFAULT_BRANCH=master ZHRN_BEFORE_SHA="$feat" ZHRN_HEAD_SHA="$h" \
			bash "$HG" push > "$tmp/r8m-$c.push.out" 2>&1
		echo $? > "$tmp/r8m-$c.push.rc"
	) >/dev/null 2>&1
	rm -rf "$d"
	for k in staged pr push; do [ -s "$tmp/r8m-$c.$k.rc" ] || echo 99 > "$tmp/r8m-$c.$k.rc"; done
}
r8merge a
for k in staged pr; do
	[ "$(cat "$tmp/r8m-a.$k.rc")" = 0 ] && ! grep -q 're-executing proof.*m\.txt' "$tmp/r8m-a.$k.out" &&
		ok "R8 MERGE ($k): an entry already committed on the merged-in parent is old, not re-judged" ||
		bad "R8 MERGE ($k): the merged-in entry must be accepted unjudged: rc=$(cat "$tmp/r8m-a.$k.rc") $(tail -4 "$tmp/r8m-a.$k.out")"
done
[ "$(cat "$tmp/r8m-a.push.rc")" = 0 ] &&
	ok "R8 MERGE (push): the merged-in entry's judged commit lies in BEFORE..HEAD" ||
	bad "R8 MERGE (push): the merged-in entry must be accepted: $(tail -4 "$tmp/r8m-a.push.out")"
r8merge b
for k in staged pr push; do
	[ "$(cat "$tmp/r8m-b.$k.rc")" != 0 ] && grep -q 'R8 JUDGE-ID' "$tmp/r8m-b.$k.out" &&
		grep -q 'offending entry starts: - `2026-11-11T00:00Z`' "$tmp/r8m-b.$k.out" &&
		! grep -q 'offending entry starts: - `2026-11-10T00:00Z`' "$tmp/r8m-b.$k.out" &&
		ok "R8 MERGE ($k): a new out-of-range entry written into the merge is still rejected" ||
		bad "R8 MERGE ($k): only the new entry must be rejected by R8: rc=$(cat "$tmp/r8m-b.$k.rc") $(grep -E 'R8|offending' "$tmp/r8m-b.$k.out" | head -6)"
done

# PMC: a merge git commits by itself (a clean `git merge`, `git pull`) runs
# pre-merge-commit, never pre-commit, and writes MERGE_HEAD only after that
# hook. The installed pre-merge-commit hook derives the merged parents and runs
# the pre-commit guards with them, so such a merge is guarded as
# `git merge --no-commit` + `git commit` is: a merged-in judged entry stays
# old (MERGE), a merge that leaves two active plans is refused (R5).
pmc=$(mktemp -d) pmc_inst="$PWD/scripts/install-git-hooks.sh"
(
	cd "$pmc" && git init -q -b master up && cd up && git config user.email t@t &&
		git config user.name t && git config commit.gpgsign false && git config core.hooksPath /dev/null &&
		mkdir -p scripts .monows/plans/active && cp "$pmc_inst" scripts/install-git-hooks.sh &&
		chmod u+w scripts/install-git-hooks.sh &&
		printf '{\n  "judges": ["fable", "opus"]\n}\n' > models.json &&
		printf 'c0\n' > a.txt && git add -A && git commit -qm "chore: c0" && git branch two &&
		cp "$tmp/r8-old.md" .monows/plans/active/p.md && git add -A && git commit -qm "chore: plan" &&
		git branch feat && git branch o2 &&
		printf 'm\n' > m.txt && git add -A && git commit -qm "chore: judged" && j=$(git rev-parse HEAD) &&
		{ printf '\n'; r8m_entry 2026-11-10T00:00Z "$j" 'test -f m.txt'; } >> .monows/plans/active/p.md &&
		git add -A && git commit -qm "chore: entry" && git branch o1 &&
		git checkout -q feat && printf 'w\n' > w.txt && git add -A && git commit -qm "chore: work" &&
		git checkout -q o2 && printf 'o2\n' > o2.txt && git add -A && git commit -qm "chore: o2" &&
		git checkout -q two && mkdir -p .monows/plans/active && cp "$tmp/r8-old.md" .monows/plans/active/q.md && git add -A &&
		git commit -qm "chore: second plan" && git checkout -q master &&
		cd .. && git clone -q up w && cd w && git config user.email t@t && git config user.name t &&
		git config commit.gpgsign false && git config core.hooksPath "$pmc/w/.git/hooks" &&
		bash scripts/install-git-hooks.sh && printf '#!/bin/sh\nexit 0\n' > .git/hooks/commit-msg &&
		git checkout -q feat && git checkout -q two && git checkout -q -b ffb origin/master~1 &&
		git branch trk feat && git branch -u origin/master trk && git checkout -q feat
) >/dev/null 2>&1 || bad "PMC fixture setup failed"
[ -x "$pmc/w/.git/hooks/pre-merge-commit" ] &&
	ok "PMC install creates the pre-merge-commit hook" ||
	bad "PMC install did not create the pre-merge-commit hook"
pmc_merge() { # <label> <branch> <git args...> -> $pmc/<label>.{out,rc}; a merge commit stays on rc 0
	local l="$1" b="$2"
	shift 2
	( cd "$pmc/w" && git checkout -q "$b" && git rev-parse HEAD > "$pmc/$l.before" && git "$@" ) > "$pmc/$l.out" 2>&1
	echo $? > "$pmc/$l.rc"
}
pmc_merged() { # <label> <message>: accepted, the guard ran, and the merge commit exists
	[ "$(cat "$pmc/$1.rc")" = 0 ] && grep -q 'Plan guards on staged plans' "$pmc/$1.out" &&
		git -C "$pmc/w" rev-parse -q --verify HEAD^2 >/dev/null &&
		ok "$2" || bad "$2: rc=$(cat "$pmc/$1.rc") $(tail -4 "$pmc/$1.out")"
	git -C "$pmc/w" reset -q --hard "$(cat "$pmc/$1.before")" 2>/dev/null
}
pmc_merge merge feat merge --no-edit origin/master
pmc_merged merge "PMC a clean git merge is guarded and its merged-in judged entry stays old"
pmc_merge pull feat pull -q --no-rebase --no-edit origin master
pmc_merged pull "PMC git pull is guarded and its merged-in judged entry stays old (FETCH_HEAD)"
pmc_merge octo feat merge --no-edit origin/o1 origin/o2
pmc_merged octo "PMC an octopus merge is guarded and its merged-in judged entry stays old"
pmc_merge noff ffb merge --no-ff -m "chore: no-ff" origin/master
pmc_merged noff "PMC a --no-ff merge of a fast-forwardable branch is guarded"
pmc_merge bare trk merge --no-edit
pmc_merged bare "PMC a bare git merge of the upstream is guarded"
pmc_merge barepull trk pull -q --no-rebase --no-edit
pmc_merged barepull "PMC a bare git pull is guarded"
pmc_merge ff ffb merge -q --ff-only origin/master
[ "$(cat "$pmc/ff.rc")" = 0 ] && [ "$(git -C "$pmc/w" rev-parse HEAD)" = "$(git -C "$pmc/w" rev-parse origin/master)" ] &&
	ok "PMC a fast-forward makes no commit and runs no guard" ||
	bad "PMC fast-forward failed: $(tail -3 "$pmc/ff.out")"
pmc_before=$(git -C "$pmc/w" rev-parse two)
pmc_merge two two merge --no-edit origin/master
[ "$(cat "$pmc/two.rc")" != 0 ] && grep -q 'R5 ACTIVE-PLAN GUARD REJECTED' "$pmc/two.out" &&
	[ "$(git -C "$pmc/w" rev-parse HEAD)" = "$pmc_before" ] &&
	ok "PMC a clean merge that leaves two active plans is rejected by R5" ||
	bad "PMC a merge leaving two active plans must be rejected: rc=$(cat "$pmc/two.rc") $(tail -3 "$pmc/two.out")"
# ENV-PARENTS: the parents never come from the environment. A plain commit that
# adds an entry, with ZHRN_MERGE_PARENTS naming a dangling commit-tree commit
# whose plan already holds that entry, is still rejected as a new entry.
pmc_before=$(git -C "$pmc/w" rev-parse feat)
(
	cd "$pmc/w" && git reset -q --hard && git checkout -q feat && j=$(git rev-parse origin/master~1) &&
		{ printf '\n'; r8m_entry 2026-11-10T00:00Z "$j" 'test -f m.txt'; } >> .monows/plans/active/p.md &&
		git add -A && d=$(git commit-tree -p HEAD -m forged "$(git write-tree)") &&
		ZHRN_MERGE_PARENTS="$d" && export ZHRN_MERGE_PARENTS &&
		git commit -qm "chore: plain"
) > "$pmc/envp.out" 2>&1
pmc_rc=$?
[ "$pmc_rc" != 0 ] && grep -q 'Plan guards rejected this commit' "$pmc/envp.out" &&
	[ "$(git -C "$pmc/w" rev-parse HEAD)" = "$pmc_before" ] &&
	ok "ENV-PARENTS an exported ZHRN_MERGE_PARENTS does not exempt a plain commit's new entry" ||
	bad "ENV-PARENTS a plain commit must be rejected whatever ZHRN_MERGE_PARENTS holds: rc=$pmc_rc $(tail -6 "$pmc/envp.out")"
rm -rf "$pmc"

# R8 MERGE c: the exemption is per entry. A new entry written into the merge,
# with a judged_sha inside the range, passes R8 and still has its proof
# re-executed, while the merged-in entry beside it is not.
r8merge c
for k in staged pr; do
	[ "$(cat "$tmp/r8m-c.$k.rc")" = 0 ] && grep -q 're-executing proof.*w\.txt' "$tmp/r8m-c.$k.out" &&
		! grep -q 're-executing proof.*m\.txt' "$tmp/r8m-c.$k.out" &&
		ok "R8 MERGE ($k): a new in-range entry written into the merge is still re-executed" ||
		bad "R8 MERGE ($k): the new in-merge entry must be re-executed: rc=$(cat "$tmp/r8m-c.$k.rc") $(tail -4 "$tmp/r8m-c.$k.out")"
done

# FIXTURE-ENV: a fixture script re-run as a proof inherits the hook's GIT_DIR
# and GIT_INDEX_FILE. Its throwaway repositories must not reach the caller's.
fe=$(mktemp -d)
fe_state() { git -C "$fe/caller" for-each-ref --format='%(refname) %(objectname)'; git -C "$fe/caller" symbolic-ref HEAD; git -C "$fe/caller" config --get core.bare; }
for s in test-risk-facts.sh test-risk-verdict.sh test-agent-models.sh; do
	rm -rf "$fe/caller" && git init -q -b master "$fe/caller" &&
		git -C "$fe/caller" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init
	fe_before=$(fe_state)
	GIT_DIR="$fe/caller/.git" GIT_INDEX_FILE="$fe/caller/.git/index" bash "scripts/ci/$s" > "$fe/$s.out" 2>&1
	fe_rc=$?
	[ "$fe_rc" -eq 0 ] && [ "$(fe_state)" = "$fe_before" ] &&
		ok "FIXTURE-ENV $s under a hook's GIT_DIR leaves the caller repo untouched" ||
		bad "FIXTURE-ENV $s rc=$fe_rc; caller before: $fe_before; after: $(fe_state | tr '\n' ' ')"
done
rm -rf "$fe"

# PLAN-SHAPE (issue #217): an active plan states its outcome, success signal
# and authority, and every requirement names an acceptance command.
shape() { # <goal-body> -> problems for a plan with that Goal
	printf -- '---\nstatus: active\nlane: normal\n---\n# T\n\n%s\n## Validation\n' "$1" > "$tmp/shape.md"
	zhrn_plan_shape_problems "$tmp/shape.md"
}
sg_head='## Goal
- outcome: o
- success_signal: s
- actors: a
- authority: owner'
[ -z "$(shape "$sg_head
- requirements:
  - R1: r | acceptance: \`test -d .\` | source: owner
  - R2: r | acceptance: \`echo a | grep -q a\` and a reviewer reads it | source: owner")" ] &&
	ok "PLAN-SHAPE a well-formed Goal passes (pipes inside a backticked command too)" ||
	bad "PLAN-SHAPE a well-formed Goal must pass"
[ -z "$(shape "$sg_head
- requirements: none until the map is decided")" ] &&
	ok "PLAN-SHAPE a wayfinder Goal with no requirements yet passes" ||
	bad "PLAN-SHAPE a Goal without requirements must pass"
sp=$(shape "$sg_head
- requirements:
  - R1: r | acceptance: \`test -d .\` | source: owner
  - R2: r | source: owner")
[ "$sp" = "R2: no \`acceptance:\`" ] && ok "PLAN-SHAPE a requirement without acceptance is rejected by id" ||
	bad "PLAN-SHAPE R2 without acceptance: got '$sp'"
sp=$(shape "$sg_head
- requirements:
  - R3: r | acceptance: a reviewer reads it | source: \`docs/x.md\`")
[ "$sp" = "R3: \`acceptance:\` names no backticked command" ] &&
	ok "PLAN-SHAPE a prose acceptance is rejected (a backticked source does not count)" ||
	bad "PLAN-SHAPE prose acceptance: got '$sp'"
sp=$(shape '## Goal
- outcome: o
- success_signal:
- authority: owner')
[ "$sp" = "\`## Goal\` has no \`- success_signal:\`" ] && ok "PLAN-SHAPE an empty success_signal is rejected" ||
	bad "PLAN-SHAPE empty success_signal: got '$sp'"
sp=$(shape '## Goal
- outcome: o
- success_signal: s')
[ "$sp" = "\`## Goal\` has no \`- authority:\`" ] && ok "PLAN-SHAPE a missing authority is rejected" ||
	bad "PLAN-SHAPE missing authority: got '$sp'"
[ -z "$(shape '## Goal
- outcome: o
- success_signal: s
- authority:
  - owner decision 2026-11-09 (grill)
  - docs/decisions/0020-orchestrate-and-autopilot.md
- requirements:
  - R1: r | acceptance: `test -d .` | source: owner')" ] &&
	ok "PLAN-SHAPE an authority given as nested sub-bullets passes" ||
	bad "PLAN-SHAPE a nested authority list must pass"
sp=$(shape '## Goal
- outcome: o
- success_signal: s
- authority:
- requirements: none yet')
[ "$sp" = "\`## Goal\` has no \`- authority:\`" ] && ok "PLAN-SHAPE an empty authority followed by a sibling bullet is rejected" ||
	bad "PLAN-SHAPE empty authority before a sibling: got '$sp'"
sp=$(shape '## Goal
- outcome: o
- success_signal: s
- authority:

  - owner')
[ "$sp" = "\`## Goal\` has no \`- authority:\`" ] && ok "PLAN-SHAPE an empty authority followed by a blank line is rejected" ||
	bad "PLAN-SHAPE empty authority before a blank line: got '$sp'"
sp=$(shape '## Goals
- outcome: o')
[ "$sp" = "no \`## Goal\` section" ] && ok "PLAN-SHAPE a plan without ## Goal is rejected" ||
	bad "PLAN-SHAPE no Goal: got '$sp'"

# End to end: the staged active plan is linted; a completed plan is not.
shape_range() { # <plan-path> -> guard rc for a Goal whose R1 lacks acceptance
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			printf '# x\n' > README.md && git add -A && git commit -qm base &&
			mkdir -p "$(dirname "$1")" &&
			printf -- '---\nstatus: active\nlane: normal\n---\n# T\n\n## Goal\n- outcome: o\n- success_signal: s\n- authority: owner\n- requirements:\n  - R1: r | source: owner\n\n## Validation\n' > "$1" &&
			git add -A && mkdir g && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans "$1" HEAD : "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
shape_range .monows/plans/active/p.md && bad "PLAN-SHAPE a staged active plan missing acceptance must be rejected" ||
	ok "PLAN-SHAPE a staged active plan missing acceptance is rejected"
shape_range .monows/plans/completed/p.md && ok "PLAN-SHAPE a completed plan is not linted" ||
	bad "PLAN-SHAPE must leave completed plans alone"

# APPEND-ONLY (issue #218): committed Validation entries and Log
# blocked/decision entries never disappear or change, except in the handoff
# step 6 compaction (completed/ move, status and lifecycle completed, absorb).
ao_log_start='- 2026-11-01T00:00Z — main — start — begin'
ao_log_dec='- 2026-11-01T00:05Z — main — decision — keep the parser'
ao_log_done='- 2026-11-01T00:09Z — main — done — parser landed'
ao_log_absorb='- 2026-11-02T00:00Z — closure — decision — absorb: none'
ao_v_rc='- `2026-11-01T00:10Z` — phase `main` — verdict: REQUEST_CHANGES — mode: gate
  - `test -d .`
  - requests: 1. fix the parser'
ao_v_ok='- `2026-11-01T00:20Z` — phase `main` — verdict: APPROVED — mode: full
  - `test -d .`
  - proof_classes: output, unit
  - judge: independent
  - judge_model: fable
  - judged_sha: 0123abcd'
ao_plan() { # <status> <lifecycle> <log-block> <validation-block>
	printf -- '---\nstatus: %s\nlane: normal\n---\n# T\n\n%s\n## Log\n%s\n\n## Validation\n%s\n\n## Current State and Next Action\n- active_phase: none\n- lifecycle_status: %s\n' \
		"$1" "$GOAL" "$3" "$4" "$2"
}
ao_case() { # <new-path> <status> <lifecycle> <log-block> <validation-block> -> guard rc
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active .monows/plans/completed &&
			ao_plan active in-progress "$ao_log_start
$ao_log_dec
$ao_log_done" "$ao_v_rc

$ao_v_ok" > .monows/plans/active/p.md && git add -A && git commit -qm base &&
			if [ "$1" != .monows/plans/active/p.md ]; then git mv .monows/plans/active/p.md "$1"; fi &&
			ao_plan "$2" "$3" "$4" "$5" > "$1" && git add -A && mkdir g &&
			if [ -n "${AO_RANGE:-}" ]; then # the pushed range, as CI and pre-push see it
				git commit -qm next && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans "$1" HEAD~1 HEAD "$d/g"
			else
				ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans "$1" HEAD : "$d/g"
			fi
	) > "$tmp/ao.out" 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
ao_full_log="$ao_log_start
$ao_log_dec
$ao_log_done"
ao_case .monows/plans/active/p.md active in-progress "$ao_full_log" "$ao_v_rc

$ao_v_ok" && ok "APPEND-ONLY an unchanged history is accepted" ||
	bad "APPEND-ONLY an unchanged history must be accepted"
ao_case .monows/plans/active/p.md active in-progress "$ao_full_log" "$ao_v_ok" &&
	bad "APPEND-ONLY deleting a REQUEST_CHANGES entry must be rejected" ||
	ok "APPEND-ONLY deleting a REQUEST_CHANGES entry is rejected"
ao_case .monows/plans/active/p.md active in-progress "$ao_full_log" "$ao_v_rc

$(printf '%s\n' "$ao_v_ok" | sed 's/judge_model: fable/judge_model: opus/')" &&
	bad "APPEND-ONLY rewriting a committed Validation entry must be rejected" ||
	ok "APPEND-ONLY rewriting a committed Validation entry is rejected"
ao_case .monows/plans/active/p.md active in-progress "$ao_log_start
- 2026-11-01T00:05Z — main — decision — keep the parser (edited)
$ao_log_done" "$ao_v_rc

$ao_v_ok" && bad "APPEND-ONLY rewriting a Log decision must be rejected" ||
	ok "APPEND-ONLY rewriting a Log decision is rejected"
# The sanctioned compaction: start/done dropped, the last entry per phase kept.
ao_case .monows/plans/completed/p.md completed completed "$ao_log_dec
$ao_log_absorb" "$ao_v_ok" && ok "APPEND-ONLY the handoff compaction is accepted" ||
	bad "APPEND-ONLY the handoff compaction must be accepted"
ao_case .monows/plans/completed/p.md completed completed "$ao_log_dec
$ao_log_absorb" "$ao_v_rc" && bad "APPEND-ONLY a compaction dropping the phase's last entry must be rejected" ||
	ok "APPEND-ONLY a compaction dropping the phase's last entry is rejected"
ao_case .monows/plans/completed/p.md completed completed "$ao_log_absorb" "$ao_v_ok" &&
	bad "APPEND-ONLY a compaction dropping a decision must be rejected" ||
	ok "APPEND-ONLY a compaction dropping a decision is rejected"
ao_case .monows/plans/completed/p.md completed completed "$ao_log_dec" "$ao_v_ok" &&
	bad "APPEND-ONLY a compaction with no absorb decision must be rejected" ||
	ok "APPEND-ONLY a compaction with no absorb decision is rejected"
ao_case .monows/plans/active/p.md active completed "$ao_log_dec
$ao_log_absorb" "$ao_v_ok" && bad "APPEND-ONLY a compaction that stays under active/ must be rejected" ||
	ok "APPEND-ONLY a compaction that stays under active/ is rejected"

# A rename keeps the plan's history: the rename source is the old side, so
# renaming cannot launder a dropped entry (staged and range), and a pure rename
# neither rejects nor re-judges the entries it carries.
for ao_mode in staged range; do
	ao_r=""; [ "$ao_mode" = range ] && ao_r=1
	AO_RANGE=$ao_r ao_case .monows/plans/active/p2.md active in-progress "$ao_full_log" "$ao_v_rc

$ao_v_ok" && ok "APPEND-ONLY a pure rename of an active plan is accepted ($ao_mode)" ||
		bad "APPEND-ONLY a pure rename must be accepted without re-judging old entries ($ao_mode)"
	AO_RANGE=$ao_r ao_case .monows/plans/active/p2.md active in-progress "$ao_log_start
$ao_log_done" "" && bad "APPEND-ONLY dropping entries under a rename must be rejected ($ao_mode)" ||
		{ grep -q "APPEND-ONLY GUARD REJECTED" "$tmp/ao.out" && ok "APPEND-ONLY dropping entries under a rename is rejected ($ao_mode)" ||
			bad "APPEND-ONLY rename drop rejected for the wrong reason ($ao_mode): $(head -3 "$tmp/ao.out")"; }
done

# BASELINE (issue #219): an active plan's first `done` sits below a
# `baseline: <sha> <cmd> rc=<n>` Log line; baseline.sh writes those lines.
bl_plan() { # <log-block> -> active plan on stdout
	printf -- '---\nstatus: active\nlane: normal\n---\n# T\n\n%s\n## Log\n%s\n\n## Validation\n\n## Current State and Next Action\n- active_phase: main\n- lifecycle_status: in-progress\n' \
		"$GOAL" "$1"
}
bl_case() { # <log-block> -> guard rc for that Log staged over an empty-Log base
	local d rc
	d=$(mktemp -d)
	(
		cd "$d" && git init -q -b master && git config user.email t@t && git config user.name t &&
			mkdir -p .monows/plans/active && bl_plan '' > .monows/plans/active/p.md && git add -A && git commit -qm base &&
			bl_plan "$1" > .monows/plans/active/p.md && git add -A &&
			mkdir g && ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$d/g"
	) >/dev/null 2>&1
	rc=$?
	rm -rf "$d"
	return $rc
}
bl_base='- 2026-11-10T00:00:00Z — main — decision — baseline: 0123abcd bash scripts/ci/test-guards.sh rc=0'
bl_start='- 2026-11-10T00:01Z — main — start — begin'
bl_done='- 2026-11-10T00:09Z — main — done — R1 landed'
bl_case "$bl_start
$bl_done" && bad "BASELINE a done entry with no baseline must be rejected" ||
	ok "BASELINE a done entry with no baseline is rejected"
bl_case "$bl_base
$bl_start
$bl_done" && ok "BASELINE a done entry below a baseline line is accepted" ||
	bad "BASELINE a done entry below a baseline line must be accepted"
bl_case "$bl_start
$bl_done
$bl_base" && bad "BASELINE a baseline written after the first done must be rejected" ||
	ok "BASELINE a baseline written after the first done is rejected"
bl_case "$bl_start
- 2026-11-10T00:09Z — main — done — R1 landed, baseline: 0123abcd bash scripts/ci/test-guards.sh rc=0" &&
	bad "BASELINE a done entry carrying its own baseline must be rejected" ||
	ok "BASELINE a done entry cannot certify its own baseline"
bl_case "$bl_start
$bl_done
  - baseline: 0123abcd bash scripts/ci/test-guards.sh rc=0" &&
	bad "BASELINE a baseline sub-bullet under the done entry must be rejected" ||
	ok "BASELINE a baseline sub-bullet under the done entry is rejected"
bl_case "$bl_start" && ok "BASELINE a plan with no done entry needs no baseline yet" ||
	bad "BASELINE must not demand a baseline before any done"

# baseline.sh end to end: a passed subset is recorded with HEAD and each rc,
# the guard then accepts a done entry, and AGENTS.md supplies the default list.
bd=$(mktemp -d)
(
	cd "$bd" && git init -q -b master && git config user.email t@t && git config user.name t &&
		mkdir -p .monows/plans/active && bl_plan "$bl_start" > .monows/plans/active/p.md &&
		printf '# A\n\n## Gate Commands\n\n```bash\n# a comment\ntest -d .\n\nfalse\n```\n\n## Other\n\n```bash\nnot-a-gate\n```\n' > AGENTS.md &&
		git add -A && git commit -qm base
) >/dev/null 2>&1
bl_bin="$PWD/scripts/workflow/baseline.sh"
bl_list=$( cd "$bd" && bash "$bl_bin" --list 2>/dev/null )
[ "$bl_list" = "test -d .
false" ] && ok "BASELINE baseline.sh reads the AGENTS.md gate commands only" ||
	bad "BASELINE baseline.sh --list got: $bl_list"
bl_sha=$(git -C "$bd" rev-parse HEAD)
( cd "$bd" && bash "$bl_bin" -- 'test -d .' 'exit 3' ) >/dev/null 2>&1
bl_rc=$?
bl_log=$(awk '$0=="## Log"{on=1;next} /^## /{on=0} on && /baseline:/' "$bd/.monows/plans/active/p.md")
[ "$bl_rc" = 0 ] && printf '%s\n' "$bl_log" | grep -q " — main — decision — baseline: $bl_sha test -d \. rc=0\$" &&
	printf '%s\n' "$bl_log" | grep -q "baseline: $bl_sha exit 3 rc=3\$" &&
	[ "$(printf '%s\n' "$bl_log" | grep -c .)" = 2 ] &&
	ok "BASELINE baseline.sh appends one entry per command with HEAD and rc" ||
	bad "BASELINE baseline.sh rc=$bl_rc log: $bl_log"
(
	cd "$bd" &&
		awk -v d="$bl_done" '{print} /baseline: .* exit 3 rc=3$/{print d}' .monows/plans/active/p.md > p.tmp &&
		mv p.tmp .monows/plans/active/p.md && git add .monows/plans/active/p.md && mkdir g &&
		ZHRN_DEFAULT_BRANCH=master zhuards_guard_plans .monows/plans/active/p.md HEAD : "$bd/g"
) >/dev/null 2>&1 && ok "BASELINE the guard accepts a done entry after baseline.sh ran" ||
	bad "BASELINE the guard must accept a done entry after baseline.sh ran"
( cd "$bd" && git rm -qf .monows/plans/active/p.md && bash "$bl_bin" -- true ) >/dev/null 2>&1
[ $? = 2 ] && ok "BASELINE baseline.sh exits 2 with no active plan" ||
	bad "BASELINE baseline.sh must exit 2 with no active plan"
rm -rf "$bd"

# TRIP: each validator has a committed bad fixture that must make it fail.
tl=$(mktemp -d)
mkdir -p "$tl/scripts/ci" "$tl/docs" "$tl/cli" "$tl/skills" "$tl/setup"
gfix "$tl"
cp scripts/ci/verify-doc-links.sh "$tl/scripts/ci/"
( cd "$tl" && bash scripts/ci/verify-doc-links.sh ) >/dev/null 2>&1 &&
	ok "TRIP verify-doc-links control tree is clean" ||
	bad "TRIP verify-doc-links control tree must pass"
cp scripts/ci/fixtures/doc-links-bad.md "$tl/docs/"
tl_out=$( cd "$tl" && bash scripts/ci/verify-doc-links.sh 2>&1 )
tl_rc=$?
[ "$tl_rc" -eq 1 ] && printf '%s' "$tl_out" | grep -q "broken doc cross-reference" &&
	ok "TRIP verify-doc-links fails on a broken link" ||
	bad "TRIP verify-doc-links must fail on its bad fixture (rc $tl_rc)"
rm -rf "$tl"
# An Accepted ADR's missing path is not hidden by a directory-wide .claimignore
# entry (#224); a Superseded ADR, or a per-file entry with a reason, is.
ta=$(mktemp -d)
mkdir -p "$ta/scripts/ci" "$ta/docs/decisions" "$ta/cli" "$ta/skills"
gfix "$ta"
cp scripts/ci/verify-doc-links.sh "$ta/scripts/ci/"
printf 'docs/evals/  # fixture: removed tree\n' > "$ta/.claimignore"
ta_adr() { # <status-line>
	printf '# 0001 — fixture\n\n## Status\n\n%s\n\n## Context\n\nThe ledger lives in `docs/evals/gone.md`.\n' "$1" \
		> "$ta/docs/decisions/0001-fixture.md"
}
ta_adr 'Accepted. 2026-11-10.'
ta_out=$( cd "$ta" && bash scripts/ci/verify-doc-links.sh 2>&1 )
ta_rc=$?
[ "$ta_rc" -eq 1 ] && printf '%s' "$ta_out" | grep -q '0001-fixture.md -> docs/evals/gone.md' &&
	ok "TRIP verify-doc-links: a directory .claimignore entry does not cover an Accepted ADR" ||
	bad "TRIP an Accepted ADR citing a missing path under an ignored directory must fail (rc $ta_rc: $ta_out)"
ta_adr 'Superseded by commit `d8ed43e` — historical record.'
( cd "$ta" && bash scripts/ci/verify-doc-links.sh ) >/dev/null 2>&1 &&
	ok "TRIP verify-doc-links: a Superseded ADR keeps the directory exemption" ||
	bad "TRIP a Superseded ADR under a directory exemption must pass"
ta_adr 'Accepted. 2026-11-10.'
printf 'docs/evals/gone.md  # fixture: per-file historical path\n' >> "$ta/.claimignore"
( cd "$ta" && bash scripts/ci/verify-doc-links.sh ) >/dev/null 2>&1 &&
	ok "TRIP verify-doc-links: a per-file .claimignore entry still covers an Accepted ADR" ||
	bad "TRIP a per-file exemption must cover an Accepted ADR"
rm -rf "$ta"
vs_out=$(bash scripts/ci/validate-skill.sh scripts/ci/fixtures/bad-skill/SKILL.md 2>&1)
vs_rc=$?
[ "$vs_rc" -ne 0 ] && printf '%s' "$vs_out" | grep -q "they must match" &&
	ok "TRIP validate-skill fails on a name/directory mismatch" ||
	bad "TRIP validate-skill must fail on its bad fixture (rc $vs_rc)"

# NEST: the suite run from a real pre-commit hook (as proof replay does) must
# leave the calling repository's HEAD, index and config untouched. `commit -a`
# hands the hook an absolute GIT_INDEX_FILE (a plain commit's is relative and
# harmless). The nested run skips this block so it does not recurse.
if [ -z "${ZHRN_GUARDS_NESTED:-}" ]; then
	nest=$(mktemp -d)
	gfix "$nest"
	git -C "$nest" config user.email outer@test
	git -C "$nest" config core.hooksPath "$nest/.git/hooks"
	printf '#!/bin/sh\nZHRN_GUARDS_NESTED=1 bash "%s/scripts/ci/test-guards.sh" > "%s/log" 2>&1\n' \
		"$PWD" "$nest" > "$nest/.git/hooks/pre-commit"
	chmod +x "$nest/.git/hooks/pre-commit"
	nest_cfg=$(git -C "$nest" config --local --list)
	printf 'x\n' > "$nest/a.txt"
	git -C "$nest" add a.txt
	if git -C "$nest" commit -qam outer >/dev/null 2>&1; then
		[ "$(git -C "$nest" rev-list --count HEAD)" = 1 ] &&
			[ "$(git -C "$nest" ls-files)" = a.txt ] &&
			[ -z "$(git -C "$nest" status --porcelain -- . ':!log')" ] &&
			[ "$(git -C "$nest" config --local --list)" = "$nest_cfg" ] &&
			ok "NEST suite inside a pre-commit hook leaves the caller's repo untouched" ||
			bad "NEST suite inside a pre-commit hook changed the caller's HEAD/index/config"
	else
		bad "NEST suite inside a pre-commit hook failed (log: $(tail -3 "$nest/log" 2>/dev/null))"
	fi
	rm -rf "$nest"
fi

# WT: the installer must work from a linked worktree, where .git is a file.
wt=$(mktemp -d); INSTALLER="$PWD/scripts/install-git-hooks.sh"
if git init -q "$wt/main" && git -C "$wt/main" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "chore: init" &&
	git -C "$wt/main" worktree add -q "$wt/linked" 2>/dev/null &&
	(cd "$wt/linked" && bash "$INSTALLER" --force >/dev/null 2>&1) &&
	[ -x "$wt/main/.git/hooks/pre-commit" ]; then
	ok "WT installer runs from a linked worktree and writes the common hooks dir"
else
	bad "WT installer failed from a linked worktree"
fi
rm -rf "$wt"

rm -rf "$tmp" "$GUARD"
echo
echo "guards: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
