#!/bin/bash
# validate-skill.sh - Validate skill structure and quality
#
# Errors (exit 1) are reserved for things that break a skill at load time
# (malformed frontmatter, a missing name/description, a `name` that does not
# match its directory) and for one policy rule: `version` and `tags` live under
# `metadata` as quoted strings, never top-level, and every metadata value is a
# quoted string. Everything else is a warning.
#
# Structure follows docs/guides/prompt-engineering-principles.md: no required
# XML sections, boilerplate security block, or example quota. Those checks
# pushed skills toward repeated, rule-heavy context; judgment and progressive
# disclosure replace them.

set -euo pipefail

inc() {
  local var_name="$1"
  local current_value="${!var_name-0}"
  printf -v "$var_name" '%s' "$(( current_value + 1 ))"
}

get_description_length() {
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$SKILL_FILE" <<'PY'
from pathlib import Path
import re
import sys

text = Path(sys.argv[1]).read_text(errors='ignore').replace('\r\n', '\n').replace('\r', '\n')
m = re.match(r'^---\n(.*?)\n---\n', text, re.S)
if not m:
    print(0)
    raise SystemExit

frontmatter = m.group(1)
desc_match = re.search(r'^description:\s*(.*)$', frontmatter, re.M)
if not desc_match:
    print(0)
    raise SystemExit

rest = desc_match.group(1).strip()
if rest.startswith(('>', '|')):
    lines = frontmatter.splitlines()
    start = None
    for i, line in enumerate(lines):
        if line.startswith('description:'):
            start = i + 1
            break
    chunks = []
    if start is not None:
        for line in lines[start:]:
            if line.startswith(' ') or line.startswith('\t'):
                chunks.append(line.strip())
            else:
                break
    print(len(' '.join(chunks).strip()))
else:
    print(len(rest.strip('"\'')))
PY
  else
    awk '
      BEGIN { in_frontmatter=0; in_description=0; desc="" }
      /^---$/ {
        if (in_frontmatter == 0) { in_frontmatter=1; next }
        else { exit }
      }
      in_frontmatter == 1 {
        if (in_description == 0 && $0 ~ /^description:[[:space:]]*/) {
          line = $0
          sub(/^description:[[:space:]]*/, "", line)
          desc = line
          if (line ~ /^[>|]/) {
            desc = ""
            in_description = 1
          } else {
            print length(desc)
            exit
          }
          next
        }
        if (in_description == 1) {
          if ($0 ~ /^[ \t]/) {
            gsub(/^[ \t]+/, "", $0)
            if (desc != "") desc = desc " "
            desc = desc $0
            next
          }
          print length(desc)
          exit
        }
      }
      END {
        if (in_description == 1) print length(desc)
        else if (desc != "") print length(desc)
        else print 0
      }
    ' "$SKILL_FILE"
  fi
}

SKILL_FILE="$1"
JSON_OUTPUT="${2:-}"

if [ ! -f "$SKILL_FILE" ]; then
  echo "❌ File not found: $SKILL_FILE"
  exit 1
fi

SKILL_DIR="$(dirname "$SKILL_FILE")"
SKILL_NAME="$(basename "$SKILL_DIR")"
TEST_DIR="$SKILL_DIR/tests"
SCRIPTS_DIR="$SKILL_DIR/scripts"

# Suppress output if JSON mode
if [ -n "$JSON_OUTPUT" ]; then
  exec 3>&1
  exec 1>/dev/null
else
  exec 3>&1
fi

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Validating: $SKILL_FILE"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

ERRORS=0
WARNINGS=0

# Metrics
LINE_COUNT=0
TEST_COVERAGE=0
SCRIPT_COUNT=0

# Check results
FRONTMATTER_PASS=false
TESTS_PASS=false
SCRIPTS_PASS=false
REFERENCES_PASS=false

# Check frontmatter
echo "📋 Frontmatter"
if ! grep -q "^---$" "$SKILL_FILE"; then
  echo "  ❌ Missing YAML frontmatter"
      inc ERRORS
else
  echo "  ✅ Has YAML frontmatter"
  FRONTMATTER_PASS=true

  # Check required fields
  if ! grep -q "^name:" "$SKILL_FILE"; then
    echo "  ❌ Missing 'name' field"
    inc ERRORS
    FRONTMATTER_PASS=false
  else
    echo "  ✅ Has 'name' field"
  fi

  if ! grep -q "^description:" "$SKILL_FILE"; then
    echo "  ❌ Missing 'description' field"
    inc ERRORS
    FRONTMATTER_PASS=false
  else
    echo "  ✅ Has 'description' field"

    # Check description length
    desc_length=$(get_description_length)
    if [ "$desc_length" -gt 200 ]; then
      echo "  ⚠️  Description may be too long (>200 chars)"
      inc WARNINGS
    fi
  fi

  declared_name=$(sed -n 's/^name:[[:space:]]*//p' "$SKILL_FILE" | head -1 | tr -d '"'"'"'"' | tr -d '[:space:]')
  if [ -n "$declared_name" ] && [ "$declared_name" != "$SKILL_NAME" ]; then
    echo "  ❌ 'name' is '$declared_name' but the directory is '$SKILL_NAME' — they must match"
    inc ERRORS
    FRONTMATTER_PASS=false
  fi

  # version and tags are not read by any host: they live under metadata as
  # strings, and a top-level one is an error. argument-hint, model and
  # allowed-tools stay top-level (Claude Code reads them only there).
  fm_lines=$(awk 'NR==1&&/^---$/{f=1;next} f&&/^---$/{exit} f' "$SKILL_FILE")
  toplevel_moved=$(printf '%s\n' "$fm_lines" | sed -E -n 's/^["'"'"']?(version|tags)["'"'"']?[[:space:]]*:.*/\1/p' | sort -u | paste -sd, - | sed 's/,/, /g')
  if [ -n "$toplevel_moved" ]; then
    echo "  ❌ Top-level '$toplevel_moved' must move under 'metadata' as strings"
    inc ERRORS
    FRONTMATTER_PASS=false
  fi
  # Every metadata value must be a quoted string (a trailing # comment is fine);
  # an inline map on the 'metadata:' line itself is rejected too.
  bad_meta=$(printf '%s\n' "$fm_lines" | awk '
    function bad(t) { printf "%s ", t; n++ }
    /^metadata:/ { m=1; seen=1; v=$0; sub(/^metadata:[ \t]*/,"",v); if (v != "" && v !~ /^#/) bad("metadata(inline)"); next }
    m && /^#/ { next }
    m && /^[^ \t]/ { m=0 }
    m && /^[ \t]*(#.*)?$/ { next }
    m {
      entries++
      if ($0 !~ /^[ \t]+[A-Za-z0-9_.-]+:/) { k=$0; sub(/^[ \t]+/,"",k); bad("unsupported-line(" substr(k,1,20) ")"); next }
      v=$0; sub(/^[ \t]+[A-Za-z0-9_.-]+:[ \t]*/,"",v)
      if (v !~ /^"([^"\\]|\\.)*"[ \t]*(#.*)?$/ && v !~ /^\047([^\047]|\047\047)*\047[ \t]*(#.*)?$/) {
        k=$0; sub(/^[ \t]+/,"",k); sub(/:.*/,"",k); bad(k)
      }
    }
    END { if (seen && !entries && !n) printf "metadata(empty)" }')
  if [ -n "$bad_meta" ]; then
    echo "  ❌ metadata value(s) must be quoted strings: $bad_meta"
    inc ERRORS
    FRONTMATTER_PASS=false
  fi
  if printf '%s\n' "$fm_lines" | awk '/^metadata:/{m=1;next} m&&/^[^ \t]/{m=0} m&&/^[ \t]+version:/{found=1} END{exit !found}'; then
    echo "  ✅ Has 'metadata.version'"
  else
    echo "  ⚠️  Missing 'metadata.version'"
    inc WARNINGS
  fi
fi

echo ""

# Check references and defer-to boundary
echo "🔀 Boundaries"
if [ -d "$SKILL_DIR/references" ]; then
  echo "  ✅ Has references/ for progressive disclosure"
  REFERENCES_PASS=true
fi
if grep -qE "Defer To Instead|^Defer to:" "$SKILL_FILE"; then
  echo "  ✅ Names what it defers to"
else
  echo "  ⚠️  Missing a 'Defer to:' line"
  inc WARNINGS
fi

echo ""

# Check line count
echo "📏 Token Efficiency"
LINE_COUNT=$(wc -l < "$SKILL_FILE")
if [ "$LINE_COUNT" -le 150 ]; then
  echo "  ✅ Line count OK: $LINE_COUNT/150"
elif [ "$LINE_COUNT" -le 180 ]; then
  echo "  ⚠️  Slightly over: $LINE_COUNT/150 (consider trimming)"
  inc WARNINGS
else
  echo "  ⚠️  Exceeds guideline: $LINE_COUNT/150 (move content to references/ when practical)"
  inc WARNINGS
fi

echo ""

# Check for scripts
echo "📜 Scripts"
if [ -d "$SCRIPTS_DIR" ]; then
  SCRIPT_COUNT=$(find "$SCRIPTS_DIR" -type f \( -name "*.sh" -o -name "*.py" \) | wc -l)
  if [ "$SCRIPT_COUNT" -gt 0 ]; then
    echo "  ✅ Has $SCRIPT_COUNT script(s)"
    SCRIPTS_PASS=true
  else
    echo "  ⚠️  Scripts directory exists but empty"
    inc WARNINGS
  fi
else
  echo "  ℹ️  No scripts directory (optional)"
fi

echo ""

# Check for tests
echo "🧪 Tests"
if [ -d "$TEST_DIR" ]; then
  test_files=$(find "$TEST_DIR" -type f \( -name "*.py" -o -name "*.bats" -o -name "test_*.sh" \) | wc -l)
  if [ "$test_files" -gt 0 ]; then
    echo "  ✅ Has $test_files test file(s)"

    # Run tests if available
    if command -v pytest &> /dev/null && ls "$TEST_DIR"/*.py &> /dev/null 2>&1; then
      echo "  🔄 Running pytest..."
      if pytest "$TEST_DIR" --quiet --tb=no 2>&1 | grep -q "passed"; then
        echo "  ✅ Tests pass"
        TESTS_PASS=true

        # Try to get coverage if available
        if command -v coverage &> /dev/null; then
          coverage_output=$(coverage report 2>/dev/null | tail -1 | awk '{print $NF}' || echo "0%")
          TEST_COVERAGE="${coverage_output%\%}"
          echo "  📊 Coverage: ${TEST_COVERAGE}%"
        fi
      else
        echo "  ❌ Tests failed"
        inc ERRORS
      fi
    elif command -v bats &> /dev/null && ls "$TEST_DIR"/*.bats &> /dev/null 2>&1; then
      echo "  🔄 Running bats..."
      if bats "$TEST_DIR"/*.bats &> /dev/null; then
        echo "  ✅ Bash tests pass"
        TESTS_PASS=true
      else
        echo "  ❌ Bash tests failed"
        inc ERRORS
      fi
    fi
  else
    echo "  ⚠️  Test directory exists but empty"
    inc WARNINGS
  fi
else
  echo "  ℹ️  No tests directory (target: 80% of skills)"
fi

echo ""

# Check for common anti-patterns
echo "🚫 Anti-Patterns"
anti_patterns_found=false

if grep -q "TODO\|FIXME\|XXX" "$SKILL_FILE"; then
  echo "  ⚠️  Contains TODO/FIXME markers"
  inc WARNINGS
  anti_patterns_found=true
fi

if grep -q "You should\|You must\|You can" "$SKILL_FILE"; then
  echo "  ⚠️  Uses second-person (prefer imperative or third-person)"
  inc WARNINGS
  anti_patterns_found=true
fi

# A relative markdown link in any .md under the skill directory must resolve
# inside it: installed skills sit flat (skills/<name>/), so a link that climbs
# out of the skill dead-ends after install (skills/stages/work/SKILL.md:15).
if command -v python3 >/dev/null 2>&1; then
  escaping_links="$(python3 -I - "$SKILL_DIR" <<'PY'
import os, re, sys
root = os.path.normpath(os.path.abspath(sys.argv[1]))
link = re.compile(r'\]\(\s*<?([^)\s>]+)')
refdef = re.compile(r'^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)')
for dirpath, _, names in os.walk(root):
    for name in sorted(names):
        if not name.endswith('.md'):
            continue
        path = os.path.join(dirpath, name)
        fence = None
        with open(path, encoding='utf-8', errors='replace') as fh:
            for n, line in enumerate(fh, 1):
                m = re.match(r'\s*(`{3,}|~{3,})', line)
                if m:
                    run = m.group(1)
                    if fence is None:
                        fence = run
                    elif run[0] == fence[0] and len(run) >= len(fence) and not line.strip()[len(run):]:
                        fence = None
                    continue
                if fence:
                    continue
                bare = re.sub(r'`[^`]*`', '', line)
                targets = link.findall(bare) + refdef.findall(bare)
                for target in targets:
                    target = target.split('#', 1)[0]
                    if not target or re.match(r'[a-zA-Z][a-zA-Z0-9+.-]*:', target) or target.startswith('/'):
                        continue
                    dest = os.path.normpath(os.path.join(dirpath, target))
                    if os.path.commonpath([root, dest]) != root:
                        print(f"{os.path.relpath(path, root)}:{n} -> {target}")
PY
)"
  if [ -n "$escaping_links" ]; then
    echo "  ❌ Relative link(s) escape the skill directory (dead after a flat install; skills/stages/work/SKILL.md:15):"
    printf '%s\n' "$escaping_links" | sed 's/^/     /'
    echo "     Next: name the target skill and its file instead, e.g. the \`work\` skill's \`work-swarm.md\` reference."
    inc ERRORS
    anti_patterns_found=true
  fi
else
  echo "  ⚠️  python3 not found; relative-link escape check skipped"
  inc WARNINGS
fi

# Every skill named in a "Defer to:" line or a "Defer To Instead" section must
# exist under skills/<name>/ or skills/<category>/<name>/; a compound target
# (`brainstorm grill`) is checked by its first word.
SKILLS_ROOT="$(cd "$(dirname "$SKILL_FILE")/.." && pwd)"
[ "$(basename "$SKILLS_ROOT")" = skills ] || SKILLS_ROOT="$(dirname "$SKILLS_ROOT")"
missing_refs=""
for ref in $(awk '/^Defer to:/{print; next} /^## /{on=/Defer To Instead/; next} on && /^- `/' "$SKILL_FILE" |
  grep -oE '`[a-z][a-z0-9-]*[ `]' | tr -d '` ' | sort -u); do
  [ -d "$SKILLS_ROOT/$ref" ] || ls -d "$SKILLS_ROOT"/*/"$ref" >/dev/null 2>&1 || missing_refs="$missing_refs $ref"
done
if [ -n "$missing_refs" ]; then
  echo "  ❌ Defers to non-existent skill(s):$missing_refs"
  inc ERRORS
  anti_patterns_found=true
fi

if [ "$anti_patterns_found" = false ]; then
  echo "  ✅ No common anti-patterns detected"
fi

echo ""

# Summary
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Summary"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

STATUS="fail"
if [ "$ERRORS" -eq 0 ] && [ "$WARNINGS" -eq 0 ]; then
  echo "✅ PASS - No issues found"
  STATUS="pass"
  exit_code=0
elif [ "$ERRORS" -eq 0 ]; then
  echo "⚠️  PASS WITH WARNINGS - $WARNINGS warning(s)"
  STATUS="pass_with_warnings"
  exit_code=0
else
  echo "❌ FAIL - $ERRORS error(s), $WARNINGS warning(s)"
  STATUS="fail"
  exit_code=1
fi

# JSON report goes to stdout only in JSON mode; nothing is written to disk,
# so a CI run leaves the checkout untouched.
if [ -n "$JSON_OUTPUT" ]; then
  cat >&3 << EOF
{
  "skill": "$SKILL_NAME",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "checks": {
    "frontmatter": $FRONTMATTER_PASS,
    "tests": $TESTS_PASS,
    "scripts": $SCRIPTS_PASS,
    "references": $REFERENCES_PASS
  },
  "metrics": {
    "line_count": $LINE_COUNT,
    "test_coverage": $TEST_COVERAGE,
    "script_count": $SCRIPT_COUNT
  },
  "errors": $ERRORS,
  "warnings": $WARNINGS,
  "status": "$STATUS"
}
EOF
fi

exit $exit_code
