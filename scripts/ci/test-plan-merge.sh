#!/usr/bin/env bash
# The plan merge driver end to end (plan zhrn-plan-state, R11): two clones merge
# each other's plan change, then the block-conflict rate over the replay set.
#
# Usage: bash scripts/ci/test-plan-merge.sh
#   Part 1  two clones, each appends one line to the block and edits the body:
#           driver set   -> git merge exits 0, plan byte-identical in both merge orders
#           driver unset -> stock git conflicts on the same two commits
#           duplicate seq with different bytes -> the driver refuses, merge conflicts
#   Part 2  block-conflict rate over cli/tests/fixtures/plan-corpus (rebuilt by its
#           reconstruct.sh). One trial per snapshot triple (i, i+1, i+2) of a plan:
#           O = migrate(snapshot i); A and B are two writers who each saw only O:
#           A adds the block lines of transition i+1, B those of transition i+2,
#           each renumbered to the next free seq on O. Each side's body is its
#           snapshot's body; body conflicts are informational and never gate (Q27).
#           Kill condition: more than 1 block conflict in 50 trials -> exit 1.
# Builds zhrn from cli/ unless ZHRN_BIN names a built one. Needs bun and git.
# Exit: 0 pass; 1 a check failed or the kill condition is crossed; 3 cannot run.
set -euo pipefail
export LC_ALL=C

case "${1:-}" in
  -h | --help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  '') ;;
  *) echo "error: unknown argument '$1'" >&2; exit 2 ;;
esac

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
cannot() { echo "error: $*" >&2; exit 3; }

command -v bun >/dev/null || cannot "bun is not on PATH"
mkdir -p "$WORK/bin"
if [ -n "${ZHRN_BIN:-}" ]; then
  [ -x "$ZHRN_BIN" ] || cannot "ZHRN_BIN=$ZHRN_BIN is not executable"
  ln -s "$ZHRN_BIN" "$WORK/bin/zhrn"
else
  (cd "$ROOT/cli" && bun build src/cli.ts --outfile "$WORK/bin/zhrn" --target bun >"$WORK/build.log" 2>&1) ||
    { cat "$WORK/build.log" >&2; cannot "bun build of cli/src/cli.ts failed"; }
  chmod +x "$WORK/bin/zhrn"
fi
export PATH="$WORK/bin:$PATH"
zhrn --version >/dev/null 2>&1 || cannot "the zhrn at $WORK/bin/zhrn does not run"
zhrn plan --help >/dev/null 2>&1 || cannot "this zhrn has no 'plan' command"

# Git that sees only what this script sets: no user config, no hooks, a fixed identity.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=plan-merge GIT_AUTHOR_EMAIL=plan-merge@example.invalid
export GIT_COMMITTER_NAME=plan-merge GIT_COMMITTER_EMAIL=plan-merge@example.invalid

PLAN=.monows/plans/active/demo.md
ATTR='.monows/plans/**/*.md merge=zhrn-plan'
DRIVER='zhrn plan merge %O %A %B %P'
SHA_A=1111111111111111111111111111111111111111
SHA_B=2222222222222222222222222222222222222222
V_BUILD="v: build 1 APPROVED gate same-session model-a $SHA_A 0123456789ab"
V_BUILD_OTHER="v: build 1 REQUEST_CHANGES gate same-session model-b $SHA_B 0123456789ab"
V_SHIP="v: ship 1 REQUEST_CHANGES full independent model-b $SHA_B ba9876543210"
GOAL_OLD='- outcome: merge without conflicts'
GOAL_NEW='- outcome: merge without conflicts, in either order'
LOG_OLD='- created'
LOG_NEW='- created, then gated'

# append_line FILE LINE: what a writing verb does, one line directly above the closing delimiter.
append_line() {
  awk -v line="$2" 'NR > 1 && !done && $0 == "---" { print line; done = 1 } { print }' "$1" >"$1.tmp"
  mv "$1.tmp" "$1"
}
# edit_body FILE FROM TO: replace one whole body line.
edit_body() {
  awk -v from="$2" -v to="$3" '$0 == from { $0 = to } { print }' "$1" >"$1.tmp"
  mv "$1.tmp" "$1"
}

# seed NAME: a bare origin with the plan on main, plus clones NAME/one and NAME/two.
seed() {
  local d="$WORK/$1"
  mkdir -p "$d"
  git init -q --bare -b main "$d/origin.git"
  git clone -q "$d/origin.git" "$d/seed" 2>/dev/null
  (
    cd "$d/seed"
    git checkout -q -b main
    mkdir -p "$(dirname "$PLAN")"
    printf '%s\n' "$ATTR" >.gitattributes
    {
      printf '%s\n' '---' 'zhrn-plan: 1' 'lane: normal' "base: $SHA_A rc=0" 'phase: build' 'phase: ship' 'after: ship build'
      printf 'p: build 1 output,unit\tbun test\n'
      printf 'p: ship 1 output\tgh pr checks\n'
      printf '%s\n' '---' '# Demo plan' '' '## Goal' "$GOAL_OLD" '' '## Notes' '- none yet' '' '## Log' "$LOG_OLD"
    } >"$PLAN"
    git add -A
    git commit -q -m 'chore: seed the plan'
    git push -q origin main
  )
  git clone -q "$d/origin.git" "$d/one"
  git clone -q "$d/origin.git" "$d/two"
}
# change CLONE BRANCH BLOCK_LINE [BODY_FROM BODY_TO]: one commit on BRANCH, pushed.
change() {
  (
    cd "$1"
    git checkout -q -b "$2"
    append_line "$PLAN" "$3"
    if [ $# -ge 5 ]; then edit_body "$PLAN" "$4" "$5"; fi
    git commit -q -am "feat: $2"
    git push -q origin "$2"
  )
}
# merge_in CLONE BRANCH: fetch and merge origin/BRANCH; prints the transcript, returns git's exit code.
merge_in() {
  local rc=0
  git -C "$1" fetch -q origin
  echo "\$ git merge origin/$2    # in clone $(basename "$1")"
  git -C "$1" merge --no-edit "origin/$2" >"$WORK/merge.log" 2>&1 || rc=$?
  sed 's/^/  /' "$WORK/merge.log"
  echo "  exit $rc"
  return "$rc"
}
unmerged() { git -C "$1" diff --name-only --diff-filter=U; }

echo "== Part 1: two clones =="
echo "zhrn: $(zhrn --version 2>/dev/null || echo unknown); $(git --version)"
echo ".gitattributes: $ATTR"

echo
echo "-- driver set: merge.zhrn-plan.driver = $DRIVER"
seed with
for c in one two; do git -C "$WORK/with/$c" config merge.zhrn-plan.driver "$DRIVER"; done
got=$(git -C "$WORK/with/one" check-attr merge -- "$PLAN")
[ "$got" = "$PLAN: merge: zhrn-plan" ] || fail "the attribute does not select the driver: $got"
change "$WORK/with/one" one "$V_BUILD" "$GOAL_OLD" "$GOAL_NEW"
change "$WORK/with/two" two "$V_SHIP" "$LOG_OLD" "$LOG_NEW"
merge_in "$WORK/with/one" two || fail "driver set: merging two into one did not exit 0"
merge_in "$WORK/with/two" one || fail "driver set: merging one into two did not exit 0"
cmp "$WORK/with/one/$PLAN" "$WORK/with/two/$PLAN" || fail "driver set: the plan differs between the two merge orders"
for want in "$V_BUILD" "$V_SHIP" "$GOAL_NEW" "$LOG_NEW"; do
  grep -qxF -- "$want" "$WORK/with/one/$PLAN" || fail "driver set: the merged plan lost the line: $want"
done
if grep -q '^<<<<<<<' "$WORK/with/one/$PLAN"; then fail "driver set: conflict markers in the merged plan"; fi
[ -z "$(git -C "$WORK/with/one" status --porcelain)" ] || fail "driver set: clone one is not clean after the merge"
echo "plan blob in clone one: $(git -C "$WORK/with/one" hash-object "$PLAN")"
echo "plan blob in clone two: $(git -C "$WORK/with/two" hash-object "$PLAN")"
echo "merged block:"
awk 'NR > 1 && $0 == "---" { print; exit } { print }' "$WORK/with/one/$PLAN" | sed 's/^/  | /'
echo "PASS driver set: exit 0 in both merge orders, plan byte-identical"

echo
echo "-- driver unset: the same two commits with stock git"
seed without
change "$WORK/without/one" one "$V_BUILD" "$GOAL_OLD" "$GOAL_NEW"
change "$WORK/without/two" two "$V_SHIP" "$LOG_OLD" "$LOG_NEW"
if merge_in "$WORK/without/one" two; then fail "driver unset: the merge did not conflict"; fi
[ "$(unmerged "$WORK/without/one")" = "$PLAN" ] || fail "driver unset: the plan is not the unmerged path"
grep -q '^<<<<<<<' "$WORK/without/one/$PLAN" || fail "driver unset: no conflict markers in the plan"
echo "PASS driver unset: git merge conflicts on the plan"

echo
echo "-- driver set, duplicate seq: both clones write v build 1 with different bytes"
seed dup
for c in one two; do git -C "$WORK/dup/$c" config merge.zhrn-plan.driver "$DRIVER"; done
change "$WORK/dup/one" one "$V_BUILD"
change "$WORK/dup/two" two "$V_BUILD_OTHER"
if merge_in "$WORK/dup/one" two; then fail "duplicate seq: the merge did not conflict"; fi
grep -qF "refused: build v seq 1: duplicate seq with different bytes; next: resolve $PLAN by hand, then git add $PLAN" "$WORK/merge.log" ||
  fail "duplicate seq: the refusal line is missing"
[ "$(unmerged "$WORK/dup/one")" = "$PLAN" ] || fail "duplicate seq: the plan is not the unmerged path"
echo "PASS duplicate seq: the driver refuses and git reports the conflict"

echo
echo "== Part 2: block-conflict rate over the replay set =="
[ -f "$ROOT/cli/src/plan/migrate.ts" ] || cannot "cli/src/plan/migrate.ts is missing; the rate needs migrate()"
bash "$ROOT/cli/tests/fixtures/plan-corpus/reconstruct.sh" "$WORK/corpus" >"$WORK/reconstruct.log" 2>&1 ||
  { cat "$WORK/reconstruct.log" >&2; cannot "reconstruct.sh failed"; }
cat >"$WORK/rate.ts" <<'EOF'
// argv: <repo root> <corpus dir> <scratch dir>. Prints one row per plan and the totals;
// exits 1 when block conflicts exceed 1 in 50 trials or nothing could be measured.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Rec = { kind: string; phase?: string; seq?: number }
const [root, corpus, scratch] = process.argv.slice(2) as [string, string, string]
const plan = join(root, 'cli', 'src', 'plan')
const { migrate } = await import(join(plan, 'migrate.ts'))
const { parseBlock, serializeBlock, serializeRecord } = await import(join(plan, 'block.ts'))
const { recordKey, runMergeWith } = await import(join(plan, 'merge.ts'))
mkdirSync(scratch, { recursive: true })

/**
 * What a writer who has only seen O makes of the transition before -> after:
 * O's block plus the lines that transition added, each renumbered to the next
 * free seq of its kind and phase on O, over after's body.
 */
function side(o: string, before: string, after: string): { text: string; added: number; skipped: number; rewritten: number } {
  const po = parseBlock(o)
  const pb = parseBlock(before)
  const pa = parseBlock(after)
  const had = new Set(pb.block.records.map(recordKey))
  // A line migrate() wrote differently for the later snapshot under a key the earlier one has: no verb rewrites a line.
  const lines = new Set(pb.block.records.map(serializeRecord))
  const rewritten = pa.block.records.filter((r: Rec) => had.has(recordKey(r)) && !lines.has(serializeRecord(r))).length
  const phases = new Set(po.block.phases.map((p: { name: string }) => p.name))
  const closed = po.block.records.some((r: Rec) => r.kind === 'close')
  const added: Rec[] = pa.block.records.filter((r: Rec) => !had.has(recordKey(r)))
  // A line the ancestor's block cannot hold: its phase is not declared there, or the plan is already closed.
  const fits = added.filter((r) => (r.kind === 'close' ? !closed : phases.has(r.phase)))
  const next = new Map<string, number>()
  for (const r of po.block.records as Rec[]) {
    if (r.kind !== 'close') next.set(r.kind + ' ' + r.phase, Math.max(next.get(r.kind + ' ' + r.phase) ?? 0, r.seq as number))
  }
  const renumbered = fits
    .filter((r) => r.kind !== 'close')
    .sort((x, y) => (x.seq as number) - (y.seq as number))
    .map((r) => {
      const seq = (next.get(r.kind + ' ' + r.phase) ?? 0) + 1
      next.set(r.kind + ' ' + r.phase, seq)
      return { ...r, seq }
    })
  const records = [...po.block.records.filter((r: Rec) => r.kind !== 'close'), ...renumbered, ...[...po.block.records, ...fits].filter((r: Rec) => r.kind === 'close')]
  return { text: serializeBlock({ ...po.block, records }) + after.slice(pa.end), added: fits.length, skipped: added.length - fits.length, rewritten }
}

let trials = 0, block = 0, body = 0, unordered = 0, appended = 0, skipped = 0, rewritten = 0, unmigrated = 0
const head = (text: string): string => {
  const p = parseBlock(text)
  return p.ok ? text.slice(0, p.end) : text
}
const refusals: string[] = []
console.log('plan\tsnapshots\ttrials\tblock_conflicts\tbody_conflicts')
for (const slug of readdirSync(corpus).sort()) {
  const snaps = readdirSync(join(corpus, slug)).sort().map((f) => readFileSync(join(corpus, slug, f), 'latin1'))
  const migrated = snaps.map((text) => {
    try {
      const out = migrate(text) as string
      return parseBlock(out).ok ? out : null
    } catch {
      return null
    }
  })
  unmigrated += migrated.filter((m) => m === null).length
  let t = 0, bl = 0, bo = 0
  for (let i = 0; i + 2 < migrated.length; i++) {
    const [o, m1, m2] = [migrated[i], migrated[i + 1], migrated[i + 2]]
    if (o == null || m1 == null || m2 == null) continue
    const a = side(o, o, m1)
    const b = side(o, m1, m2)
    appended += a.added + b.added
    skipped += a.skipped + b.skipped
    rewritten += a.rewritten + b.rewritten
    const drive = (x: string, y: string, tag: string) => {
      const [O, A, B] = ['o', 'a', 'b'].map((n) => join(scratch, [slug, i, tag, n].join('-'))) as [string, string, string]
      writeFileSync(O, o, 'latin1')
      writeFileSync(A, x, 'latin1')
      writeFileSync(B, y, 'latin1')
      let err = ''
      const code = runMergeWith({ codec: { parseBlock, serializeBlock }, stderr: (s: string) => void (err += s) }, O, A, B, 'plan.md')
      return { code, err, out: readFileSync(A, 'latin1') }
    }
    const ab = drive(a.text, b.text, 'ab')
    const ba = drive(b.text, a.text, 'ba')
    t++
    if (ab.code === 0 && ba.code === 0) {
      if (ab.out !== ba.out) unordered++
    } else if (ab.err.startsWith('refused: body:') && ba.err.startsWith('refused: body:')) {
      bo++
      // The markers name the sides, so only the merged block is compared.
      if (head(ab.out) !== head(ba.out)) unordered++
    }
    else if (ab.code === 1 || ba.code === 1) {
      bl++
      refusals.push('plan ' + slug + ', i ' + i + ': ' + (ab.err || ba.err).trim().replace(/; next: .*$/, ''))
    } else throw new Error(slug + ' ' + i + ': the driver exited ' + ab.code + '/' + ba.code + ': ' + ab.err + ba.err)
  }
  console.log([slug, snaps.length, t, bl, bo].join('\t'))
  trials += t
  block += bl
  body += bo
}
for (const r of refusals) console.log('block conflict: ' + r)
console.log('snapshots migrate() could not convert: ' + unmigrated + '; block lines appended across the trials: ' + appended + '; lines left out because the ancestor block cannot hold them: ' + skipped + '; lines migrate() rewrote under an existing key (left out): ' + rewritten)
console.log('trials: ' + trials + '; block conflicts: ' + block + '; body conflicts (informational, not concurrent edits; Q27 reports them separately): ' + body + '; merged blocks that differ by merge order: ' + unordered)
if (trials === 0) {
  console.log('FAIL: no trial ran, the rate is not measured')
  process.exit(1)
}
if (unordered > 0) {
  console.log('FAIL: a merged block depends on the merge order')
  process.exit(1)
}
console.log('block-conflict rate: ' + block + '/' + trials + ' (' + ((100 * block) / trials).toFixed(2) + '%); kill condition: more than 1 in 50')
if (block * 50 > trials) {
  console.log('FAIL: kill condition crossed')
  process.exit(1)
}
console.log('PASS block-conflict rate within 1 in 50')
EOF
bun "$WORK/rate.ts" "$ROOT" "$WORK/corpus" "$WORK/rate" || fail "block-conflict rate"

echo
echo "test-plan-merge: OK"
