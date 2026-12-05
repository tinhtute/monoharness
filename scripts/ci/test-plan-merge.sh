#!/usr/bin/env bash
# The plan merge driver end to end (plan zhrn-plan-state, R11): two clones merge
# each other's plan change, then the two-writer block-conflict rate (owner ruling M-e).
#
# Usage: bash scripts/ci/test-plan-merge.sh
#   Part 1  two clones, each appends one line to the block and edits the body:
#           driver set   -> git merge exits 0, plan byte-identical in both merge orders
#           driver unset -> stock git conflicts on the same two commits
#           duplicate seq with different bytes -> the driver refuses, merge conflicts
#   Part 2  over cli/tests/fixtures/plan-corpus (rebuilt by its reconstruct.sh):
#           M-d replay rate, informational only (consecutive transitions recast as concurrent).
#           M-e gate: per distinct migrated block O, one trial per pair of open phases;
#           writer A and writer B each run a real writing verb (verbs.ts: gate with each
#           verdict, amend, block, unblock) on their own phase of O, then merge.ts merges
#           them over O in both orders. Checks: same bytes in both orders, the result
#           parses, keeps every appended line and O's body, and equals the verbs applied
#           in sequence. Same-phase concurrent gates must hit the M-c refusal; not counted.
#           Kill condition: fewer than 50 trials on migrated blocks, or more than 1 conflict in 50.
#           PLAN_MERGE_DIR=<dir with merge.ts, block.ts, types.ts> swaps in another driver.
# Builds zhrn from cli/ unless ZHRN_BIN names a built one. Needs bun and git.
# Exit: 0 pass; 1 a check failed or the kill condition is crossed; 3 cannot run.
set -euo pipefail
export LC_ALL=C

case "${1:-}" in
  -h | --help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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
cat >"$WORK/replay.ts" <<'EOF'
// argv: <repo root> <corpus dir> <scratch dir>. Prints one row per plan and the totals;
// informational only (M-d, superseded by M-e for the gate): never exits non-zero.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Rec = { kind: string; phase?: string; seq?: number }
const [root, corpus, scratch] = process.argv.slice(2) as [string, string, string]
const plan = join(root, 'cli', 'src', 'plan')
const { migrate } = await import(join(plan, 'migrate.ts'))
const { parseBlock, serializeBlock, serializeRecord } = await import(join(plan, 'block.ts'))
const { recordKey, runMergeWith } = await import(join(process.env.PLAN_MERGE_DIR || plan, 'merge.ts'))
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
    } else refusals.push('plan ' + slug + ', i ' + i + ': the driver exited ' + ab.code + '/' + ba.code + ': ' + (ab.err + ba.err).trim())
  }
  console.log([slug, snaps.length, t, bl, bo].join('\t'))
  trials += t
  block += bl
  body += bo
}
for (const r of refusals) console.log('block conflict: ' + r)
console.log('snapshots migrate() could not convert: ' + unmigrated + '; block lines appended across the trials: ' + appended + '; lines left out because the ancestor block cannot hold them: ' + skipped + '; lines migrate() rewrote under an existing key (left out): ' + rewritten)
console.log('M-d trials: ' + trials + '; block conflicts: ' + block + '; body conflicts (informational, not concurrent edits; Q27 reports them separately): ' + body + '; merged blocks that differ by merge order: ' + unordered)
console.log('M-d replay rate (informational, not a gate; superseded by M-e): ' + block + '/' + trials + (trials ? ' (' + ((100 * block) / trials).toFixed(2) + '%)' : '') + (unordered ? '; ' + unordered + ' merged blocks differ by merge order' : ''))
EOF
cat >"$WORK/two-writer.ts" <<'EOF'
// argv: <repo root> <corpus dir> <scratch dir>. M-e: synthetic two-writer trials.
// Each side runs a real writing verb (verbs.ts runVerbWith, HEAD and proofs
// injected) on a different open phase of the same migrated snapshot O; the two
// results merge through merge.ts over O in both orders. Exit 1 when fewer than
// 50 two-writer trials ran, when block conflicts exceed 1 in 50, or when a
// merged result breaks an invariant. PLAN_MERGE_DIR swaps in another merge.ts
// (with its ./block and ./types beside it) to prove the gate can fail.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Rec = { kind: string; phase?: string; seq?: number }
type Block = { lane: string; base: unknown; phases: { name: string; after: string[] }[]; records: Rec[] }
const [root, corpus, scratch] = process.argv.slice(2) as [string, string, string]
const plan = join(root, 'cli', 'src', 'plan')
const { migrate } = await import(join(plan, 'migrate.ts'))
const { parseBlock, serializeBlock, serializeRecord } = await import(join(plan, 'block.ts'))
const { runVerbWith, isDone, laneOk } = await import(join(plan, 'verbs.ts'))
const { runMergeWith } = await import(join(process.env.PLAN_MERGE_DIR || plan, 'merge.ts'))

const SHA_A = '1'.repeat(40)
const SHA_B = '2'.repeat(40)
const P = 'plan.md'
const deps = { resolveHead: async () => SHA_A, runProof: async () => 0 }

// The real verb on a plan whose bytes are text; null when the verb refuses.
async function verb(slug: string, text: string, argv: string[]): Promise<string | null> {
  // One repository per plan, so the verb finds exactly one active plan.
  const repo = join(scratch, 'repo-' + slug)
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(repo, '.monows', 'plans', 'active'), { recursive: true })
  const path = join(repo, '.monows', 'plans', 'active', slug + '.md')
  writeFileSync(path, text, 'latin1')
  let err = ''
  const ctx = { cwd: repo, env: {}, stdout: () => {}, stderr: (s: string) => void (err += s) }
  const code = await runVerbWith(argv[0], argv.slice(1), ctx, deps)
  const out = readFileSync(path, 'latin1')
  if (code !== 0) {
    if (out !== text) throw new Error(argv.join(' ') + ': refused but wrote the plan')
    return null
  }
  return out
}
// Writing verbs a writer may run on one phase; side tags A/B keep the bytes of the two writers apart.
function actions(phase: string, side: 'a' | 'b'): { name: string; argv: string[] }[] {
  const sha = side === 'a' ? SHA_A : SHA_B
  const gate = (v: string) => ({ name: 'gate-' + v, argv: ['gate', phase, '--verdict', v, '--mode', 'full', '--judge', 'independent', '--judge-model', 'model-' + side, '--sha', sha] })
  return [
    gate('APPROVED'),
    gate('APPROVE_WITH_REQUESTS'),
    gate('REQUEST_CHANGES'),
    { name: 'amend', argv: ['amend', phase, '--classes', 'output,unit', '--proof', 'bun test --side ' + side] },
    { name: 'block', argv: ['block', phase] },
    { name: 'unblock', argv: ['unblock', phase] },
  ]
}
const records = (text: string): Set<string> => new Set((parseBlock(text).block as Block).records.map(serializeRecord))
function merge(o: string, x: string, y: string, tag: string) {
  const [O, A, B] = ['o', 'a', 'b'].map((n) => join(scratch, tag + '-' + n))
  writeFileSync(O, o, 'latin1')
  writeFileSync(A, x, 'latin1')
  writeFileSync(B, y, 'latin1')
  let err = ''
  const code = runMergeWith({ codec: { parseBlock, serializeBlock }, stderr: (s: string) => void (err += s) }, O, A, B, P)
  return { code, err, out: readFileSync(A, 'latin1') }
}

// Distinct migrated snapshots by block bytes: a later snapshot with the same block is the same trial again.
const snapshots: { slug: string; o: string; derived: boolean }[] = []
const seen = new Set<string>()
let raw = 0
for (const slug of readdirSync(corpus).sort()) {
  for (const f of readdirSync(join(corpus, slug)).sort()) {
    const o = migrate(readFileSync(join(corpus, slug, f), 'latin1')) as string
    const p = parseBlock(o)
    if (!p.ok) continue
    raw++
    if (seen.has(slug + '\0' + o.slice(0, p.end))) continue
    seen.add(slug + '\0' + o.slice(0, p.end))
    snapshots.push({ slug, o, derived: false })
  }
}
// unblock needs a blocked phase and no snapshot has one: per distinct O, also O with its first open phase
// blocked by the real block verb.
let derived = 0
for (const { slug, o } of [...snapshots]) {
  const b = parseBlock(o).block as Block
  const first = b.phases.map((ph) => ph.name).find((n) => !isDone(b, n) || !laneOk(b, n))
  if (first === undefined || b.phases.length < 2) continue
  const blocked = await verb(slug, o, ['block', first])
  if (blocked === null) continue
  snapshots.push({ slug, o: blocked, derived: true })
  derived++
}

const failures: string[] = []
const combos = new Map<string, number>()
let two = 0, twoCorpus = 0, conflicts = 0, conflictsCorpus = 0, same = 0, sameCorpus = 0, seqChecked = 0, seqRefused = 0, idx = 0
const conflictLines: string[] = []
for (const { slug, o, derived } of snapshots) {
  idx++
  const po = parseBlock(o)
  const block = po.block as Block
  const body = o.slice(po.end)
  const open = block.phases.map((ph) => ph.name).filter((n) => !isDone(block, n) || !laneOk(block, n))
  // Each applicable action, run once per phase and side on O.
  const apply = new Map<string, { name: string; argv: string[]; text: string }[]>()
  for (const ph of open) {
    for (const side of ['a', 'b'] as const) {
      const ok = []
      for (const act of actions(ph, side)) {
        const text = await verb(slug, o, act.argv)
        if (text !== null) ok.push({ ...act, text })
      }
      apply.set(ph + '\0' + side, ok)
    }
  }
  // Same phase, both sides gate: the designed M-c refusal, never in the rate.
  for (const ph of open) {
    const ga = apply.get(ph + '\0a')!.find((x) => x.name === 'gate-APPROVED')
    const gb = apply.get(ph + '\0b')!.find((x) => x.name === 'gate-REQUEST_CHANGES')
    if (ga === undefined || gb === undefined) continue
    same++
    if (!derived) sameCorpus++
    const seq = (parseBlock(ga.text).block as Block).records.filter((r) => r.kind === 'v' && r.phase === ph).reduce((m, r) => Math.max(m, r.seq as number), 0)
    const want = 'refused: ' + ph + ' v seq ' + seq + ': duplicate seq with different bytes; next: resolve ' + P + ' by hand, then git add ' + P + '\n'
    for (const [x, y, tag] of [[ga.text, gb.text, 'same-ab'], [gb.text, ga.text, 'same-ba']] as const) {
      const r = merge(o, x, y, tag)
      if (r.code !== 1 || r.err !== want || r.out !== x) failures.push(slug + ' same-phase ' + ph + ' ' + tag + ': exit ' + r.code + ', stderr ' + JSON.stringify(r.err) + (r.out !== x ? ', %A changed' : ''))
    }
  }
  // Two writers, two different open phases: one trial per phase pair, the verb pair rotating over what applies.
  let pair = 0
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const [X, Y] = [open[i] as string, open[j] as string]
      const xs = apply.get(X + '\0a')!
      const ys = apply.get(Y + '\0b')!
      const all = xs.flatMap((a) => ys.map((b) => [a, b] as const))
      if (all.length === 0) continue
      const [a, b] = all[(pair++ * 7 + idx) % all.length]!
      two++
      if (!derived) twoCorpus++
      const combo = a.name + ' x ' + b.name
      combos.set(combo, (combos.get(combo) ?? 0) + 1)
      const ab = merge(o, a.text, b.text, 'ab')
      const ba = merge(o, b.text, a.text, 'ba')
      const where = slug + ' ' + X + ':' + a.name + ' | ' + Y + ':' + b.name
      if (ab.code === 1 || ba.code === 1) {
        conflicts++
        if (!derived) conflictsCorpus++
        conflictLines.push(where + ': ' + (ab.err || ba.err).trim())
        continue
      }
      if (ab.code !== 0 || ba.code !== 0) {
        failures.push(where + ': driver exited ' + ab.code + '/' + ba.code + ' ' + (ab.err + ba.err).trim())
        continue
      }
      if (ab.out !== ba.out) failures.push(where + ': merged bytes differ by merge order')
      const pm = parseBlock(ab.out)
      if (!pm.ok) {
        failures.push(where + ': merged file does not parse')
        continue
      }
      if (ab.out.slice(pm.end) !== body) failures.push(where + ': merged body differs from O')
      const lines = new Set(ab.out.slice(0, pm.end).split('\n'))
      for (const r of [...records(a.text), ...records(b.text)]) if (!lines.has(r)) failures.push(where + ': merged block lost ' + r)
      const merged = records(ab.out)
      // Sequential replay, both orders: the second verb on the first's result. A refusal is a precondition the first changed (informational).
      for (const [first, second, side] of [[a, b, 'b'], [b, a, 'a']] as const) {
        const argv = actions(second.argv[1] as string, side).find((x) => x.name === second.name)!.argv
        const seq = await verb(slug, first.text, argv)
        if (seq === null) {
          seqRefused++
          continue
        }
        seqChecked++
        const got = records(seq)
        if (got.size !== merged.size || [...got].some((r) => !merged.has(r))) failures.push(where + ': merge differs from applying the verbs in sequence')
      }
    }
  }
}

console.log('M-e snapshots: ' + raw + ' migrated, ' + snapshots.length + ' distinct blocks, ' + derived + ' of them derived by the block verb')
console.log('M-e verb pairs (two-writer trials):')
for (const [k, v] of [...combos].sort()) console.log('  ' + v + '\t' + k)
for (const c of conflictLines) console.log('M-e block conflict: ' + c)
console.log('M-e sequential replays matching the merge: ' + seqChecked + '; replays the first verb made the second refuse (informational): ' + seqRefused)
console.log('M-e same-phase concurrent gates: ' + same + ', ' + sameCorpus + ' on migrated blocks (M-c refusal expected; not in the rate)')
console.log('M-e two-writer trials: ' + two + ' (' + twoCorpus + ' on migrated blocks, ' + (two - twoCorpus) + ' on derived ones); block conflicts: ' + conflicts + '; rate ' + conflicts + '/' + two + (two ? ' (' + ((100 * conflicts) / two).toFixed(2) + '%)' : '') + '; on migrated blocks ' + conflictsCorpus + '/' + twoCorpus + (twoCorpus ? ' (' + ((100 * conflictsCorpus) / twoCorpus).toFixed(2) + '%)' : '') + '; gate: >= 50 trials on migrated blocks and their conflicts <= 1 in 50')
if (same === 0) failures.push('no same-phase gate trial ran; the M-c refusal is not exercised')
if (twoCorpus < 50) failures.push(twoCorpus + ' two-writer trials on migrated blocks, fewer than 50; the rate is not measured')
else if (conflictsCorpus * 50 > twoCorpus) failures.push('kill condition crossed: ' + conflictsCorpus + ' block conflicts in ' + twoCorpus + ' two-writer trials on migrated blocks')
for (const f of failures) console.log('FAIL: ' + f)
if (failures.length > 0) process.exit(1)
console.log('PASS M-e block-conflict rate within 1 in 50')
EOF
echo "-- M-d replay (informational)"
bun "$WORK/replay.ts" "$ROOT" "$WORK/corpus" "$WORK/replay" || fail "the M-d replay did not run"
echo
echo "-- M-e two-writer trials (the gate)"
bun "$WORK/two-writer.ts" "$ROOT" "$WORK/corpus" "$WORK/two-writer" || fail "two-writer block-conflict rate"

echo
echo "test-plan-merge: OK"
