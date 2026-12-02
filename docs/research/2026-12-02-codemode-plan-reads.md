# Codemode batching for plan-state reads (Claude Code + pi)

Research note for the plan-turn codemode work. Builds on
[2026-11-23-code-mode-adoption.md](2026-11-23-code-mode-adoption.md) (Claude Code
Code Mode) and [2026-11-28-plan-io-turns.md](2026-11-28-plan-io-turns.md) (plan
turn cost). Date: 2026-12-02.

## 1. Executive summary

- The plan-**write** side is already deterministic: `plan-step.ts` (bun) /
  `plan-step.sh` do one transition per call and print Current State plus the
  phase `status:` lines, standing in for a re-read.
- The remaining plan turn cost is the **read** side: `work-full` step 1 load
  state, `check-durable` step 2 preflight, and `handoff` step 2 plan state each
  read several plan sections, one call per section.
- This change batches those reads into **one codemode script** on the two hosts
  that have codemode: Claude Code (experimental `REPL`/`Poll`) and pi
  (`codemode` tool). With codemode off, every procedure reads and runs
  unchanged (NG1 holds).
- The deterministic **logic stays in `plan-step.ts`**; codemode is only the
  delivery/batching layer for reads and filters. No plan-parsing or editing
  logic moves into model-written JavaScript.

## 2. The two codemodes

| | Claude Code Code Mode | pi `codemode` |
|---|---|---|
| Mechanism | `REPL` tool; model writes JS; tools are functions (`$`, `read`, ...) | `codemode` tool; model writes JS in a QuickJS sandbox (no Node/fs/network); reaches outside via `tools.*` |
| Output to model | only the script's returned value | only the script's output; `max_output_tokens` truncates, large output to a temp file |
| Maturity | experimental, off by default, may change/removed any release | first-class tool in pi |
| Forcing | opt-in env var `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` | `codemode.mode: "only"` hides other tools |
| Surfaces | interactive terminal only | pi's interactive/print/RPC/SDK modes |

Sources: https://code.claude.com/docs/en/code-mode ;
https://docs.pi.dev/latest/codemode ;
https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/settings.md .

## 3. What was adopted

Three conditional notes, each opening "On Claude Code in Code Mode (`REPL` and
`Poll` tools) or on pi in codemode (the `codemode` tool)", each moving only the
plan-state **read/filter** into one script that returns the named sections
filtered to them:

- `work-full.md` step 1 (Load state): phase block + `## Log` tail +
  `## Current State and Next Action`.
- `check-durable.md` step 2 (Preflight): selected phase + `## Current State and
  Next Action`.
- `handoff.md` step 2 (Plan state): Current State + `## Log`/`## Validation`
  tails.

Each keeps its section-slice fallback (`plan-slice.sh` / `awk`) for hosts
without codemode. Pinned whole-phrase in `cli/src/embedded.rs` like the existing
work-swarm notes, so a rewrapped line fails `cargo test`.

## 4. What was not adopted, and why

- **Plan writes stay on `plan-step.ts`.** A codemode script that mutated the plan
  by hand would reintroduce model-written edit logic, the opposite of "cố định
  hơn". Writes remain one deterministic call.
- **No pi-host build.** pi ships without plan mode and subagents; making pi a
  first-class monoharness host is a separate, larger decision (pi extensions for
  plan mode + subagents). This change only adds pi-aware read guidance for the
  day pi runs the skills; it does not make pi a host.
- **Codemode is not required or default** (NG1). It is a conditional bonus; the
  off arm is fully covered by existing gates, the on arm only by interactive
  sessions (evals cannot run codemode).

## 5. Open questions

1. Should the same batching extend to the write+verify pair (task check +
   `plan-step.ts done`) once a host proves the read batching pays off?
2. Does pi's `codemode.mode: "only"` change how the fallback reads should be
   phrased for pi consumers?
