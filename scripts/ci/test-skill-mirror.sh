#!/usr/bin/env bash
# Smoke test for tools/skill-mirror/server.ts, the local stdio MCP server that
# serves skills/{stages,reason,tools} through the MCP Skills extension (SEP-2640).
# Checks: the extension is advertised; skills/list covers every SKILL.md dir with
# digests and sizes that match the files (hashed here, not by the server); reads
# are byte-identical; traversal and symlink escapes are refused with -32602.
# Run: bash scripts/ci/test-skill-mirror.sh   (needs bun and jq)
set -euo pipefail
export LC_ALL=C
root=$(cd "$(dirname "$0")/../.." && pwd -P)
server="$root/tools/skill-mirror/server.ts"
command -v bun >/dev/null 2>&1 || { echo "test-skill-mirror: bun not found" >&2; exit 2; }
command -v jq >/dev/null 2>&1 || { echo "test-skill-mirror: jq not found" >&2; exit 2; }

tmp=$(mktemp -d)
tmp=$(cd "$tmp" && pwd -P)
cleanup() { if command -v trash >/dev/null 2>&1; then trash "$tmp" 2>/dev/null || true; else rm -rf "${tmp:?}"; fi; }
trap cleanup EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok  - $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL - $1"; }
check() { # <name> <command...>
	local name=$1
	shift
	if "$@"; then ok "$name"; else bad "$name"; fi
}

sha256() {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
fsize() { wc -c <"$1" | tr -d ' '; }

# rpc <server> <out> <request-json>... : one session, responses one per line in <out>.
rpc() {
	local srv=$1 out=$2
	shift 2
	printf '%s\n' "$@" | bun "$srv" >"$out"
}
resp() { jq -c --argjson id "$2" 'select(.id == $id)' "$1"; }

init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
inited='{"jsonrpc":"2.0","method":"notifications/initialized"}'
req() { printf '{"jsonrpc":"2.0","id":%s,"method":"%s","params":%s}' "$1" "$2" "$3"; }
readreq() { req "$1" resources/read "$(jq -cn --arg u "$2" '{uri:$u}')"; }

echo "# handshake"
out="$tmp/hs.jsonl"
rpc "$server" "$out" "$init" "$inited" "$(req 2 server/discover '{}')" "$(req 3 ping '{}')" "$(req 4 no/such '{}')"
check "initialize declares the skills extension" \
	test "$(resp "$out" 1 | jq -c '.result.capabilities.extensions["io.modelcontextprotocol/skills"] | type')" = '"object"'
check "initialize declares the resources capability" \
	test "$(resp "$out" 1 | jq -c '.result.capabilities.resources | type')" = '"object"'
check "initialize echoes the requested protocol version" \
	test "$(resp "$out" 1 | jq -r '.result.protocolVersion')" = 2025-11-25
# A dual-era stdio client probes server/discover and falls back to initialize on a non-modern error.
check "server/discover is -32601 (legacy era: client falls back to initialize)" \
	test "$(resp "$out" 2 | jq -r '.error.code')" = -32601
check "notification gets no reply (4 responses for 5 messages)" test "$(wc -l <"$out" | tr -d ' ')" -eq 4
check "unknown method is -32601" test "$(resp "$out" 4 | jq -r '.error.code')" = -32601

echo "# skills/list"
out="$tmp/list.jsonl"
rpc "$server" "$out" "$init" "$inited" "$(req 2 skills/list '{}')"
list="$tmp/list.json"
resp "$out" 2 >"$list"
want=$(cd "$root" && ls skills/stages/*/SKILL.md skills/reason/*/SKILL.md skills/tools/*/SKILL.md | wc -l | tr -d ' ')
got=$(jq '.result.skills | length' "$list")
check "skill count $got equals SKILL.md count $want" test "$got" -eq "$want"
check "result carries resultType, ttlMs, cacheScope" \
	test "$(jq -c '.result | [.resultType, (.ttlMs|type), (.cacheScope|type)]' "$list")" = '["complete","number","string"]'

# Every skill: name matches dir and URI; manifest equals the files on disk; digests and sizes match.
listed=$(jq -r '.result.skills[].frontmatter.name' "$list" | sort)
ondisk=$(cd "$root" && ls skills/stages/*/SKILL.md skills/reason/*/SKILL.md skills/tools/*/SKILL.md | sed -E 's#^skills/[^/]+/([^/]+)/SKILL\.md$#\1#' | sort)
check "listed names equal SKILL.md dir names" test "$listed" = "$ondisk"
mismatch=0
nfiles=0
tab=$(printf '\t')
for name in $ondisk; do
	dir=""
	for g in stages reason tools; do [ -f "$root/skills/$g/$name/SKILL.md" ] && dir="skills/$g/$name" && break; done
	e=$(jq -c --arg n "$name" '.result.skills[] | select(.frontmatter.name == $n)' "$list")
	if [ "$(printf '%s' "$e" | jq -r '.uri')" != "skill://$name/SKILL.md" ]; then echo "    uri mismatch: $name"; mismatch=1; fi
	if [ "$(printf '%s' "$e" | jq -r '.frontmatter.description | type')" != string ]; then echo "    no description: $name"; mismatch=1; fi
	man=$(printf '%s' "$e" | jq -r --arg p "skill://$name/" '.resources[] | (.uri | ltrimstr($p)) + "\t" + .digest + "\t" + (.size|tostring)' | sort)
	files=$(cd "$root/$dir" && find . -mindepth 1 \( -name '.*' -o -name __pycache__ -o -name node_modules \) -prune -o \( -type f -o -type l \) -print | sed -E 's#^\./##' | sort)
	if [ "$(printf '%s\n' "$man" | cut -f1)" != "$files" ]; then echo "    manifest != files: $name"; mismatch=1; fi
	while IFS="$tab" read -r rel dig size; do
		[ -n "$rel" ] || continue
		nfiles=$((nfiles + 1))
		f="$root/$dir/$rel"
		if [ "$dig" != "sha256:$(sha256 "$f")" ] || [ "$size" != "$(fsize "$f")" ]; then echo "    digest/size mismatch: $name/$rel"; mismatch=1; fi
	done <<EOF
$man
EOF
done
check "every manifest is complete; $nfiles sha256 digests and sizes match the files" test "$mismatch" -eq 0
if git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
	tracked=0
	for name in $ondisk; do
		for g in stages reason tools; do
			[ -f "$root/skills/$g/$name/SKILL.md" ] || continue
			n=$(git -C "$root" ls-files -- "skills/$g/$name" | wc -l | tr -d ' ')
			tracked=$((tracked + n))
		done
	done
	check "manifest file count $nfiles equals git ls-files count $tracked" test "$nfiles" -eq "$tracked"
fi

echo "# skills/get and resources/read"
ref=$(cd "$root/skills/stages/brainstorm" && ls references/* | head -n 1)
out="$tmp/read.jsonl"
rpc "$server" "$out" "$init" "$inited" \
	"$(req 2 skills/get '{"uri":"skill://brainstorm/SKILL.md"}')" \
	"$(readreq 3 skill://brainstorm/SKILL.md)" \
	"$(readreq 4 "skill://brainstorm/$ref")" \
	"$(req 5 skills/get "$(jq -cn --arg u "skill://brainstorm/$ref" '{uri:$u}')")" \
	"$(req 6 skills/get '{"uri":"skill://no-such-skill/SKILL.md"}')"
check "skills/get entry equals the skills/list entry" \
	test "$(resp "$out" 2 | jq -cS '.result.skill')" = "$(jq -cS '.result.skills[] | select(.frontmatter.name == "brainstorm")' "$list")"
resp "$out" 3 | jq -j '.result.contents[0].text' >"$tmp/skill.md"
resp "$out" 4 | jq -j '.result.contents[0].text' >"$tmp/ref.md"
check "SKILL.md read is byte-identical" cmp -s "$tmp/skill.md" "$root/skills/stages/brainstorm/SKILL.md"
check "$ref read is byte-identical" cmp -s "$tmp/ref.md" "$root/skills/stages/brainstorm/$ref"
check "SKILL.md mimeType is text/markdown" test "$(resp "$out" 3 | jq -r '.result.contents[0].mimeType')" = text/markdown
check "skills/get on a non-SKILL.md uri is -32602" test "$(resp "$out" 5 | jq -r '.error.code')" = -32602
check "skills/get on an unknown skill is -32602" test "$(resp "$out" 6 | jq -r '.error.code')" = -32602

echo "# traversal refused"
uris='skill://brainstorm/../../../AGENTS.md
skill://brainstorm/%2e%2e/%2e%2e/%2e%2e/AGENTS.md
skill://brainstorm/references/../../check/SKILL.md
skill://brainstorm//etc/passwd
skill://brainstorm/%2Fetc%2Fpasswd
skill://brainstorm/..%5C..%5CAGENTS.md
skill://../AGENTS.md
file:///etc/passwd'
reqfile="$tmp/trav.req"
printf '%s\n%s\n' "$init" "$inited" >"$reqfile"
id=10
while IFS= read -r u; do readreq "$id" "$u" >>"$reqfile"; echo >>"$reqfile"; id=$((id + 1)); done <<EOF
$uris
EOF
out="$tmp/trav.jsonl"
bun "$server" <"$reqfile" >"$out"
id=10
while IFS= read -r u; do
	r=$(resp "$out" "$id")
	check "refused $u" test "$(printf '%s' "$r" | jq -r '(.error.code|tostring) + "/" + (has("result")|tostring)')" = "-32602/false"
	id=$((id + 1))
done <<EOF
$uris
EOF

echo "# symlink escape refused (fixture tree)"
fx="$tmp/fx"
mkdir -p "$fx/tools/skill-mirror" "$fx/skills/stages/demo/references" "$fx/skills/reason" "$fx/skills/tools"
cp "$server" "$fx/tools/skill-mirror/server.ts"
printf -- '---\nname: demo\ndescription: "fixture"\n---\n\n# demo\n' >"$fx/skills/stages/demo/SKILL.md"
printf 'inside\n' >"$fx/skills/stages/demo/references/in.md"
printf 'secret\n' >"$fx/secret.txt"
ln -s "$fx/secret.txt" "$fx/skills/stages/demo/references/out.md"
ln -s ../../.. "$fx/skills/stages/demo/up"
ln -s in.md "$fx/skills/stages/demo/references/alias.md"
out="$tmp/fx.jsonl"
rpc "$fx/tools/skill-mirror/server.ts" "$out" "$init" "$inited" \
	"$(req 2 skills/list '{}')" \
	"$(readreq 3 skill://demo/references/out.md)" \
	"$(readreq 4 skill://demo/up/secret.txt)" \
	"$(readreq 5 skill://demo/references/alias.md)"
check "fixture manifest lists only in-tree files" \
	test "$(resp "$out" 2 | jq -c '[.result.skills[0].resources[].uri] | sort')" = '["skill://demo/SKILL.md","skill://demo/references/alias.md","skill://demo/references/in.md"]'
check "symlink to a file outside the skill is -32602" test "$(resp "$out" 3 | jq -r '.error.code')" = -32602
check "symlinked dir escaping the skill is -32602" test "$(resp "$out" 4 | jq -r '.error.code')" = -32602
check "symlink inside the skill is served" test "$(resp "$out" 5 | jq -j '.result.contents[0].text')" = inside

echo
echo "test-skill-mirror: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
