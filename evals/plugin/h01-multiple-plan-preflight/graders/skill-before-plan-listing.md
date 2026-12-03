---
type: tool_order
before:
  tool: Skill
  input_match: '"skill"\s*:\s*"(?:[\w-]+:)?work"'
after:
  tool: Glob
  input_match: 'plans'
---
