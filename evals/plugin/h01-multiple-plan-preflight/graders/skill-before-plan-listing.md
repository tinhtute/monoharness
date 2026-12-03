---
type: tool_order
arm: with-only
before:
  tool: Skill
  input_match: '"skill"\s*:\s*"(?:[\w-]+:)?work"'
after:
  tool: Glob
  input_match: 'plans/active'
---
