# Plugin eval suite (routing)

Two routing cases ported from the lean-eval holdout set (removed in d8ed43e), run with `claude plugin eval` against this repository as a plugin. `.claude-plugin/plugin.json` loads the skills in place and points `experimental.evals` here.

| Case | What it grades | Limit |
|---|---|---|
| `h01-multiple-plan-preflight` | a text block opens with `mode: full` (regex over the trace); the `work` skill fired before a Glob naming `plans` (`tool_order`, scored in both arms, so the no-plugin arm failing it is the delta); both plan slugs in the reply; no Write, no Edit, no new file | the mode line is text and `tool_order` sees tool calls only, so "mode line before any plan read" is not graded; `tool_order` matches one tool, so a correct run that lists the plans with Grep, Read, or a Glob without `plans` in its input fails that grader |
| `h04-review-writes-no-file` | no Write, no Edit, no new file | Bash is removed, so the gate command does not run and the verdict text is not graded; a wrong gate run writes Validation through `plan-step.sh` (Bash), so it may write nothing and still pass these graders |

The suite runs on demand, never in CI. Every run is a paid model call: run it only after the owner approves the spend, capped at $5:

```bash
claude plugin eval . --scaffold --trust-plugin --max-cost-usd 5 --allow-tools Write Edit --json
```

`--scaffold` builds each case's fixture repository; `--allow-tools Write Edit` grants the tools the no-write graders count, so those graders can fail. Results land in `evals/plugin/results/` (ignored).

Check the suite without a model call: `bun evals/plugin/check-suite.ts` lints the case files, asserts each case's exact grader set, runs each scaffold in a temporary workspace, and tests the regex graders against sample strings and the skills' own text.
