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
---
---
zhrn-plan: 1
lane: bogus
v: nope
---
status: active
	p: x
é not ascii
---
