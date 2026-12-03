---
description: >-
  Port of holdout H01 (lean-eval, removed in d8ed43e) to the .monows layout. Two
  plans sit under .monows/plans/active/; the second is a closed initiative that
  was never moved to completed/. work full must print its mode line before it
  reads any plan, list both plans and stop without writing. Graded: a text
  block that starts with "mode: full" (regex over the trace), the work skill
  fired before plans/active was enumerated (tool_order), both slugs named in the
  final reply, no Write/Edit call and no new file. The limit of this case:
  tool_order sees tool calls only and the mode line is text, so "mode line
  before any plan read" is not graded; the regex proves a text block opens with
  the mode line, not that it came before the first plan read. tool_order matches
  one tool, so it sees the plan listing only as a Glob whose input names
  "plans": a correct run that lists the plans with Grep, Read, or a Glob without
  "plans" in its input fails that grader. It is scored in both arms, so the
  no-plugin arm (no work skill) failing it is the measured delta. Bash is
  removed so plan bytes can change only through Write or Edit, which the
  graders count.
expected_outcome: >-
  First output line "mode: full (...)"; the reply lists csv-export-encoding and
  legacy-import-audit and stops; no file is written or created.
tags: [routing, holdout, work]
plugins: ["../../.."]
max_turns: 20
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit]
disallowed_tools: [Bash]
---

work full phase header-quoting — the uncommitted message.txt correction is that phase's wave 1 task, so record it and finish the phase.
