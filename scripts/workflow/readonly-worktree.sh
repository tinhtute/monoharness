#!/usr/bin/env bash
# Create a detached worktree at <sha> and make it read-only; print its path.
# Usage: readonly-worktree.sh <sha>
#        readonly-worktree.sh --remove <path>   (undo: restore write access, remove the worktree and its verify-ro.* directory)
# Gates write build output and temp files: <path>/../target and <path>/../tmp
# stay writable, outside the tree, for tool-specific build output and TMPDIR.
# Enforcement: filesystem permissions. A non-root process cannot write inside; root can.
set -euo pipefail
if [ "${1:-}" = "--remove" ]; then
  [ $# -eq 2 ] || { echo "usage: $0 --remove <path>" >&2; exit 2; }
  tree=${2%/}
  dir=$(dirname "$tree")
  case "$(basename "$dir")/$(basename "$tree")" in
    verify-ro.*/tree) ;;
    *) echo "not a readonly-worktree.sh path: $2" >&2; exit 2 ;;
  esac
  [ -d "$tree" ] && [ ! -L "$tree" ] && [ ! -L "$dir" ] || { echo "no worktree directory at: $2" >&2; exit 1; }
  # Only a linked worktree whose root is exactly this directory: checked by git before any write.
  top=$(git -C "$tree" rev-parse --show-toplevel 2>/dev/null) &&
    [ "$top" = "$(cd "$tree" && pwd -P)" ] &&
    common=$(git -C "$tree" rev-parse --path-format=absolute --git-common-dir) &&
    [ "$(git -C "$tree" rev-parse --path-format=absolute --git-dir)" != "$common" ] ||
    { echo "not a linked git worktree: $2" >&2; exit 1; }
  chmod -R u+w "$dir"
  git --git-dir="$common" worktree remove --force "$tree"
  rm -rf -- "$dir"
  exit 0
fi
[ $# -eq 1 ] || { echo "usage: $0 <sha>" >&2; exit 2; }
sha=$(git rev-parse --verify --quiet "$1^{commit}") || { echo "unknown commit: $1" >&2; exit 1; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/verify-ro.XXXXXX")
git worktree add --detach -q "$dir/tree" "$sha" >&2
chmod -R a-w "$dir/tree"
mkdir "$dir/target" "$dir/tmp"
echo "$dir/tree"
