---
name: bad-skill-metadata-colzero-comment
description: "Bad fixture: a column-0 comment inside metadata must not end the block, so the unquoted value after it must make validate-skill.sh exit non-zero."
metadata:
  version: "1"
# a column-0 comment does not end a YAML block
  bad: 1.0
---

# Bad skill (metadata column-0 comment)
