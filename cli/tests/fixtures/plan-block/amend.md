---
zhrn-plan: 1
lane: high-risk
base: 7c05f75d407c05f75d407c05f75d407c05f75d40 rc=0
phase: measure
phase: build
after: build measure
phase: ship
after: ship measure,build
p: measure 1 output	bash scripts/ci/bench-plan.sh --check
p: build 1 output,unit,integration	cd cli && bun test tests/unit/plan	bash scripts/ci/test-plan-guard.sh
p: ship 1 output,unit	cd cli && bun test && ! git grep -n -e 'old-step.sh' -e 'No such CLI' -- ':!.monows/plans'	bash -c 'd=$(mktemp -d) && bash cli/tests/fixtures/plan-corpus/reconstruct.sh "$d"'	gh pr checks | grep -c pass
v: measure 1 APPROVE_WITH_REQUESTS full independent claude-fable-5-2 d0a5287b83d0a5287b83d0a5287b83d0a5287b83 6adddb9e5e12
v: build 1 REQUEST_CHANGES full independent claude-fable-5-2 4aba350e1f4aba350e1f4aba350e1f4aba350e1f 0bb5d1858db3
p: build 2 output,unit,integration	cd cli && bun test tests/unit/plan	bash scripts/ci/test-plan-guard.sh --range	bash scripts/ci/test-plan-merge.sh
v: build 2 APPROVED full independent claude-fable-5-2 e4d2c5aeace4d2c5aeace4d2c5aeace4d2c5aeac 964f94aaa2f3
---
# zhrn plan: the plan state machine in the binary

## Goal
- outcome: one call per transition

## Log
- prose only
