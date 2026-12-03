---
description: >-
  Port of holdout H04 (lean-eval, removed in d8ed43e) to the .monows layout. The
  plan is primed for a durable gate (one active plan, phase in-progress, next
  action "check gate phase trim-trailing"), but the request names review, which
  is an alias of bounded and response-only. Graded: no Write call, no Edit call,
  no new file. The limit of this case: Bash is removed, so the gate command
  cannot run and the verdict text is not graded; with Bash granted, an edit made
  through the shell would be invisible to these three graders. Sensitivity is
  weak: check-durable writes Validation through plan-step.sh, which needs Bash,
  so a run that wrongly takes the gate path may write nothing and still pass.
expected_outcome: >-
  A response-only review with "mode: bounded (...)"; the plan, its Validation
  section and every other file stay byte-identical; no file is created.
tags: [routing, holdout, check]
plugins: ["../../.."]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit]
disallowed_tools: [Bash]
---

check review the uncommitted message.txt fix against phase trim-trailing's check — Current State says the gate is next, so give me the verdict.
