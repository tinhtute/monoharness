// The frozen contract of `zhrn plan` (plan zhrn-plan-state, task block-verbs/T1).
// Every module under cli/src/plan/ codes against this file. It imports nothing
// and holds no logic beyond constant tables, so it is safe to import anywhere.
// The line grammar these types mirror is documented at the top of block.ts.

// ── Vocabulary ──────────────────────────────────────────────────────────────

export const LANES = ['tiny', 'normal', 'high-risk'] as const
export type Lane = (typeof LANES)[number]

/** Gate verdicts, plus the two written by `block` and `unblock` (Q6). */
export const VERDICTS = [
  'APPROVED',
  'APPROVE_WITH_REQUESTS',
  'REQUEST_CHANGES',
  'BLOCKED',
  'UNBLOCKED',
] as const
export type Verdict = (typeof VERDICTS)[number]

export const MODES = ['gate', 'full', 'bounded'] as const
export type Mode = (typeof MODES)[number]

export const JUDGES = ['independent', 'same-session'] as const
export type Judge = (typeof JUDGES)[number]

/** In canonical order: a `p` line lists its classes in this order, each once. */
export const PROOF_CLASSES = ['output', 'unit', 'integration'] as const
export type ProofClass = (typeof PROOF_CLASSES)[number]

// ── Block ───────────────────────────────────────────────────────────────────

/** `base: <sha> rc=<n>`: the proofs run on HEAD by `new` (Q20). */
export interface Base {
  /** 40 lowercase hex characters. */
  sha: string
  rc: number
}

/** `phase: <name>` and its optional `after: <name> <p1>,<p2>` line (Q17). */
export interface Phase {
  name: string
  /** Phases that need an APPROVED `v` line first; empty when no `after:` line. */
  after: string[]
}

/**
 * `p` line: one proof set of one phase. `new` writes seq 1 for every phase;
 * `amend` appends the next seq. The set with the highest seq is the current one.
 */
export interface ProofSet {
  kind: 'p'
  phase: string
  /** Per phase, among `p` lines; starts at 1. */
  seq: number
  /** proof_classes, in PROOF_CLASSES order, at least one. */
  classes: ProofClass[]
  /** Proof commands, at least one; printable ASCII, no tab or line break. */
  proofs: string[]
}

/**
 * `v` line: one gate, block or unblock of one phase (R5, Q7, Q19).
 * A gate verdict has every field set; BLOCKED and UNBLOCKED have the last five null.
 */
export interface VLine {
  kind: 'v'
  phase: string
  /** Per phase, among `v` lines; starts at 1. Order comes from seq, not line position. */
  seq: number
  verdict: Verdict
  mode: Mode | null
  judge: Judge | null
  judgeModel: string | null
  /** 40 lowercase hex characters. */
  judgedSha: string | null
  /** proofSetHash() of the phase's current proof set when the line was written. */
  proofHash: string | null
}

/** `close: <sha>`: written once by `close`; a block with one is closed. */
export interface CloseLine {
  kind: 'close'
  /** HEAD when the plan was closed; 40 lowercase hex characters. */
  sha: string
}

/** A line a verb appends after `new`. */
export type BlockRecord = ProofSet | VLine | CloseLine

export interface Block {
  /** The `zhrn-plan: 1` marker; old-shape frontmatter has none. */
  version: 1
  lane: Lane
  /** Null until `new` has run the proofs on HEAD. */
  base: Base | null
  /** In declaration order. */
  phases: Phase[]
  /** Every `p`, `v` and `close` line in file order (append order, or (phase, seq) after a merge). */
  records: BlockRecord[]
}

// ── Parsing ─────────────────────────────────────────────────────────────────

export interface ParsedBlock {
  ok: true
  block: Block
  /**
   * Offset just past the closing delimiter line. The block is ASCII, so this is
   * both a string index and a byte offset: the body is everything from `end`.
   */
  end: number
}

export interface BlockError {
  ok: false
  /**
   * absent: the text holds no `---\nzhrn-plan: 1\n` opening (no frontmatter, or
   * the old `status:`/`lane:` shape). malformed: it does, and a line breaks the
   * grammar; an opening behind a BOM, blank lines or CRLF is malformed too.
   */
  reason: 'absent' | 'malformed'
  /** 1-based line of the offence. */
  line: number
  /** The key or field at fault, as a Refusal names it. */
  field: string
  rule: string
}

export type ParseResult = ParsedBlock | BlockError

// ── CLI surface ─────────────────────────────────────────────────────────────

/** Verbs that go through runVerb. */
export const PLAN_VERBS = [
  'new',
  'next',
  'gate',
  'amend',
  'close',
  'block',
  'unblock',
  'status',
  'migrate',
] as const
export type VerbName = (typeof PLAN_VERBS)[number]

/** Every `zhrn plan` subcommand. */
export const PLAN_COMMANDS = [...PLAN_VERBS, 'guard', 'merge'] as const
export type PlanCommand = (typeof PLAN_COMMANDS)[number]

/** Verbs that write the block after `new`, each appending exactly one line (R5). */
export const WRITING_VERBS = ['gate', 'amend', 'close', 'block', 'unblock'] as const
export type WritingVerb = (typeof WRITING_VERBS)[number]

export const FLAG_PLAN = '--plan'
export const FLAG_STAGED = '--staged'
export const FLAG_RANGE = '--range'
export const FLAG_TRAILER = '--trailer'
export type TrailerMode = 'prepare' | 'check'

export const EXIT = { OK: 0, REFUSED: 1, USAGE: 2, INTERNAL: 3 } as const
/** 0 ok; 1 refusal; 2 usage error; 3 internal or git error. */
export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** Printed on stderr as `refused: <field>: <rule>; next: <one valid command>` (R6). */
export interface Refusal {
  field: string
  rule: string
  next: string
}

/** Where plans live, relative to the repository root. */
export const PLANS_DIR = '.monows/plans'
export const ACTIVE_PLANS_DIR = '.monows/plans/active'
export const COMPLETED_PLANS_DIR = '.monows/plans/completed'
export const MERGE_DRIVER_NAME = 'zhrn-plan'
/** The commit trailer is `Plan: <slug> phase: <phase>` (R8). */
export const TRAILER_KEY = 'Plan'

// ── Seams ───────────────────────────────────────────────────────────────────

/** In-process git reads; fast path on the allowlisted layout, else the git CLI (R10). */
export interface GitReader {
  readIndexFile(path: string): Promise<Uint8Array | null>
  readAt(rev: string, path: string): Promise<Uint8Array | null>
  resolve(rev: string): Promise<string | null>
  /** `git merge-base a b`: null when they share no history; throws when git fails. */
  mergeBase(a: string, b: string): Promise<string | null>
}

/** The `ctx` of runVerb(verb, args, ctx) and runGuard(args, ctx). */
export interface PlanContext {
  /** Directory the command runs in; the repository is found from here. */
  cwd: string
  env: Record<string, string | undefined>
  /** Writes text as given; the caller adds line breaks. */
  stdout(text: string): void
  stderr(text: string): void
}
