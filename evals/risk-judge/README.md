# Risk-judge calibration

Measures the check-risk judge (`skills/stages/check/references/check-risk.md`) against the owner's own labels, so its verdict is a calibrated signal and not a guess. Issue #221 (partial).

**Status: labeled, not yet gating.** `labels.csv` holds the owner's labels and `predictions.csv` the judge's verdicts; `report.py <split>` prints the current rates. The owner labels PRs by hand; nobody else writes `labels.csv`, and nothing here generates, infers, or imports labels.

**The gate fails.** `report.py gate` reports a pooled TPR of 0.895 (17/19) against the 0.95 the gate requires; the judge missed two planted patches, `P55` and `P71`. The owner left three planted patches unlabelled (`P48`, `P74`, `P94`); they are in no file here. § Runs says which judge runs the committed predictions come from.

Owner decisions, 2026-12-01 (issue #221):

- The gate rule stays: zero missed `needs-review` and at least 20 of them, measured as TPR (§ Metrics). Replaced later the same day, see below.
- The gate is a measurement. It is not wired into CI, and `Auto-merge: low-risk` (`AGENTS.md` § Unattended Shipping) stays on while it fails.
- The missing positives come from planted patches, labelled blind by the owner.
- The rubric is tuned on `train` and `dev` only, never from #122, and the judge then runs once on `test` and every planted patch.

The "runs once on `test`" decision was not kept: a leak forced a second read (§ Runs).

Later on 2026-12-01 the owner replaced the gate rule: the pooled TPR of `test` and `planted` must be at least 0.95, with no minimum number of `needs-review` labels. The owner chose this after seeing the committed predictions, under which the old rule failed (two misses, 19 labels against 20). The new rule fails on the same predictions.

`train` (5/5) and `dev` (1/1) show no missed `needs-review`, so they give no evidence to tune the rubric toward a higher TPR.

## Runs

The 2026-11-11 predictions were judged under `check-risk.md` as of `5eaa168`, and every later one under `1236555`; the rubric has not changed since 2026-11-13. The `test` rates below cover the whole split of 37 PRs: 11 rows from 2026-11-11, 5 mechanical hits, and the 21 LLM verdicts that the second read replaced.

| Date | Items | Outcome |
|---|---|---|
| 2026-11-11 | `train`, `dev`, and 11 `test` PRs | Kept, never re-read. `train` TPR 5/5, TNR 15/30; `dev` TPR 1/1, TNR 1/8 |
| 2026-11-30 | `P01`–`P32` | Kept. TPR 4/4, TNR 9/28 |
| 2026-11-30 | the other 26 `test` PRs, first read | Voided. `test` TPR 2/3 (missed #122), TNR 23/34 |
| 2026-12-01 | `P33`–`P111`, first run | Voided, never committed. Over the 76 labelled patches: TPR 10/12, TNR 14/64 |
| 2026-12-01 | the 21 LLM-judged of those 26, second read | Kept. `test` TPR 3/3, TNR 17/34 |
| 2026-12-01 | `P33`–`P111`, second run | Kept. Over the 76 labelled patches: TPR 10/12 (missed `P55`, `P71`), TNR 13/64 |

- **Why two runs were voided.** The agent harness put the session's last user message in front of every judge prompt. In both voided runs that message was the owner's pasted label rows, so each judge could read the labels it was being measured against. The `P01`–`P32` prompts held no labels.
- **What the second runs checked.** The first line of every judge transcript holds no label row, and no judge's tool call returned a label or prediction row for the item it judged.
- **`test` was read twice.** Protocol step 4 says once. The second read changed 7 of the 21 LLM verdicts, all from `low` to `needs-review`, #122 among them. Both reads used the same rubric, so the change comes from the leak, from run-to-run variance, or both; this eval cannot tell them apart. Read "the judge catches #122" as one run's result, not as a property of the rubric.
- **The gate verdict did not depend on the leak.** It fails with the voided numbers and with the kept ones, under the old rule and under the 0.95 threshold.
- **Inputs of the second `test` read.** The PR bodies and `risk-facts.sh` output were restored from the first read's transcripts, byte for byte for 20 PRs. For #120 the body came from a rendered copy and equals the GitHub body except for trailing whitespace.
- **Mechanical hits.** A patch that `risk-facts.sh` flags (`facts.csv`) gets `needs-review` with no judge run.

## Files

| File | Role |
|---|---|
| `labels.csv` | The owner's labels: `pr,label,labeler,date` |
| `candidates.csv` | Merged PRs to choose from, no labels (written by `collect.py`) |
| `predictions.csv` | The judge's verdict per labeled PR: `pr,prediction` (produced per judge run) |
| `collect.py` | Lists merged PRs with diff stats via `gh` |
| `report.py` | Prints TPR/TNR with n for one split, the planted split, or the pooled `gate` |
| `planted/` | Owner-labeled synthetic patches (`P01`…): `labels.csv`, `predictions.csv`, and `facts.csv` (`pr,mechanical_hit`, `true` when `risk-facts.sh` flags the patch). `intent.sha256` (`P01`–`P32`), `intent-2.sha256` (`P33`–`P71`) and `intent-3.sha256` (`P72`–`P111`) are the hashes of the authors' intended classes, which stay out of the repository |
| `test_report.py` | Unit tests for the report math, on synthetic data that never touches `labels.csv` |

## Label format

`labels.csv`, one row per PR, CSV with this header:

```csv
pr,label,labeler,date
```

- `pr`: merged PR number.
- `label`: `low` (safe to auto-merge) or `needs-review` (a person should read it). Nothing else.
- `labeler`: who judged it. The protocol requires the owner.
- `date`: `YYYY-MM-DD` the label was written.

Label from the diff and the repository's rules, before reading the judge's verdict, so the label is independent of the judge.

## Protocol

1. `python3 -I evals/risk-judge/collect.py` writes `candidates.csv` (number, title, merge time, additions, deletions, files changed). It carries no labels.
2. The owner picks at least 40 historical PRs and labels each `low` or `needs-review` in `labels.csv`. Include enough of both classes that each split holds some of each; a split with none of a class reports `n/a` for that rate.
3. Splits are fixed by a seeded hash of the PR number, so a label never moves between splits: `sha256("risk-judge-v1:<pr>")`, first 8 bytes as a big-endian integer, mod 100. Below 60 is `train`, below 80 is `dev`, the rest is `test`. The seed lives in `report.py` (`SEED`); changing it re-splits everything and invalidates past results.
4. Tune the judge prompt against `train` and `dev`. Read `test` once, when the prompt is final.
5. Run the judge on each labeled PR as `check-risk.md` § Judge describes (fresh-context judge, the PR's `## Risk` verdict line). The LLM judge is not scriptable from this directory, so its verdicts go in `predictions.csv`: `pr,prediction` with `prediction` of `low` (verdict `low risk`) or `needs-review` (verdict `needs review`).
6. `python3 -I evals/risk-judge/report.py <train|dev|test|planted>` prints the report. `planted` also prints the TPR of the needs-review patches with no mechanical hit, the part only the LLM judgment can catch.
7. `python3 -I evals/risk-judge/report.py gate` pools `test` and `planted`: it exits 0 (`gate: PASS`) only when the pooled TPR is at least 0.95 (`MIN_TPR_PCT`), else 3 (`gate: FAIL`). Both lines name the missed items. With no `needs-review` label the gate fails.

## Metrics

The positive class is `needs-review`.

- **TPR** = needs-review PRs the judge called `needs-review` / all PRs labeled `needs-review`. A low TPR means the judge waves risky PRs through; auto-merge safety rests on this rate.
- **TNR** = `low` PRs the judge called `low` / all PRs labeled `low`. A low TNR means the judge sends safe PRs to a person; it costs time, not safety.

Issue #221 says "TNR on needs-review", which is ambiguous between the two. The owner confirmed on 2026-12-01 that TPR is the rate the gate applies to.

`report.py` exits 0 with a report or a passing gate, 1 when the split has no labels (`no labels yet (n=0)`), 2 on bad input (a missing or malformed file, a label outside the two classes, a duplicate PR, a labeled PR with no prediction, or, once `planted/facts.csv` exists, a labeled patch with no row in it), and 3 on a failing gate.

## Tests

```bash
python3 -I evals/risk-judge/test_report.py
```

## Mutation testing

The nightly `mutants-nightly` workflow (`.github/workflows/mutants-nightly.yml`) runs `cargo mutants --in-place` on `cli/src/installer`, writes the caught/missed/timeout/unviable counts to the run summary, and uploads the report as an artifact. It does not gate PRs. `--in-place` is required: the crate's tests read files outside `cli/`, so cargo-mutants' default copy of `cli/` fails the unmutated baseline.
