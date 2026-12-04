#!/usr/bin/env bash
# R5: a repository installed by the published Rust release (cli/v0.38.1)
# migrates under the TypeScript zhrn: update moves its legacy .zharness/ state to
# .zhrn/, uninstall exits 0, and the git worktree is clean with neither .zhrn/ nor
# .zharness/ left. The download is the published pre-rename asset, so its asset
# and binary keep the old name. Needs gh (GH_TOKEN in CI) and bun.
set -euo pipefail
# Run from inside a Git hook, the caller's GIT_* would steer the fixture repo.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
root="$(cd "$(dirname "$0")/../.." && pwd)"
tag=cli/v0.38.1
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) asset=zharness_linux_amd64.tar.gz ;;
  Linux/aarch64 | Linux/arm64) asset=zharness_linux_arm64.tar.gz ;;
  Darwin/arm64) asset=zharness_darwin_arm64.tar.gz ;;
  *) echo "rust-migration: no $tag asset for $(uname -s)/$(uname -m)" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/dl" "$work/bin"
gh release download "$tag" --repo "$(git -C "$root" remote get-url origin)" --dir "$work/dl" --pattern "$asset" --pattern checksums.txt
want=$(awk -v a="$asset" '$2 == a || $2 == "*" a { print $1; exit }' "$work/dl/checksums.txt")
[ -n "$want" ] || { echo "rust-migration: $asset missing from checksums.txt" >&2; exit 1; }
if command -v sha256sum >/dev/null; then got=$(sha256sum "$work/dl/$asset"); else got=$(shasum -a 256 "$work/dl/$asset"); fi
[ "${got%% *}" = "$want" ] || { echo "rust-migration: checksum mismatch for $asset" >&2; exit 1; }
tar -xzf "$work/dl/$asset" -C "$work/bin" zharness
rust="$work/bin/zharness"
# gh reads its auth from XDG_CONFIG_HOME, so isolate the repo registry only after the download.
export XDG_CONFIG_HOME="$work/config"
ts=(bun "$root/cli/src/cli.ts")

repo="$work/repo"
git init -q "$repo"
printf '# Mine\n\ntext\n' > "$repo/AGENTS.md"
printf 'keep/\n' > "$repo/.gitignore"
git -C "$repo" add -A
git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -qm base

(cd "$repo" && "$rust" install) >"$work/rust-install.log" 2>&1 || { cat "$work/rust-install.log" >&2; echo "rust-migration: $tag install failed" >&2; exit 1; }
[ -d "$repo/.zharness/base" ] || { echo "rust-migration: $tag install left no .zharness/base" >&2; exit 1; }

fail=0
"${ts[@]}" update --root "$repo" >"$work/update.log" 2>&1 || { cat "$work/update.log" >&2; echo "rust-migration: TS update failed on $tag state" >&2; fail=1; }
[ -d "$repo/.zhrn" ] || { echo "rust-migration: TS update left no .zhrn/" >&2; fail=1; }
[ ! -e "$repo/.zharness" ] || { echo "rust-migration: TS update left the legacy .zharness/" >&2; fail=1; }
"${ts[@]}" uninstall --root "$repo" >"$work/uninstall.log" 2>&1 || { cat "$work/uninstall.log" >&2; echo "rust-migration: TS uninstall failed on $tag state" >&2; fail=1; }
status=$(git -C "$repo" status --porcelain --untracked-files=all)
[ -z "$status" ] || { printf 'rust-migration: worktree not clean after uninstall:\n%s\n' "$status" >&2; fail=1; }
[ ! -e "$repo/.zhrn" ] || { echo "rust-migration: .zhrn/ left after uninstall" >&2; find "$repo/.zhrn" >&2; fail=1; }
[ ! -e "$repo/.zharness" ] || { echo "rust-migration: .zharness/ left after uninstall" >&2; find "$repo/.zharness" >&2; fail=1; }
[ "$fail" -eq 0 ] && echo "rust-migration: $tag state → TS update + uninstall OK ($asset)"
exit "$fail"
