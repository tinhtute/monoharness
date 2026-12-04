#!/usr/bin/env bash
# Installs the zhrn CLI from a GitHub release into ~/.local/bin.
#
# Usage: install-zhrn.sh [tag]
#   tag defaults to the latest zhrn release. Releases are triggered by
#   pushing a "cli/vX.Y.Z" tag, and the release is published under that same
#   tag with the name "zhrn X.Y.Z" — the name is what the default lookup
#   below matches on, so the tag prefix stays free to change. A pinned tag
#   from before the rename (0.41.0) is refused: those releases ship another
#   binary and asset name.
#
# Verification: the sha256 in the release's checksums.txt must always match.
#   With gh >= 2.76.0 the asset must also pass `gh release verify-asset` and
#   the release must be immutable. With an older gh the installer warns and
#   relies on the checksum alone; ZHRN_REQUIRE_ATTESTATION=1 makes an
#   older gh a hard error instead.
#
# Requires: gh (authenticated against this repo), tar.
set -euo pipefail

REPO="tinhtute/monoharness"
INSTALL_DIR="${ZHRN_INSTALL_DIR:-${HOME}/.local/bin}"

if ! command -v gh >/dev/null 2>&1; then
  echo "error: gh (GitHub CLI) is required and not on PATH" >&2
  exit 1
fi

# A CA bundle variable left pointing at a removed path (e.g. an uninstalled
# package manager) makes gh fail TLS; drop it so the system roots apply.
for var in SSL_CERT_FILE SSL_CERT_DIR CURL_CA_BUNDLE; do
  if [ -n "${!var:-}" ] && [ ! -e "${!var}" ]; then
    echo "warning: ignoring ${var}=${!var} (path does not exist)" >&2
    unset "$var"
  fi
done

# gh 2.75.0 added `release verify-asset`; 2.76.0 added `isImmutable`.
gh_version=$(gh --version 2>/dev/null | sed -n '1s/^gh version \([0-9][0-9]*\)\.\([0-9][0-9]*\)\.[0-9][0-9]*.*/\1 \2/p' || true)
verify_attestation=0
if [ -n "$gh_version" ]; then
  read -r gh_major gh_minor <<<"$gh_version"
  if [ "$gh_major" -gt 2 ] || { [ "$gh_major" -eq 2 ] && [ "$gh_minor" -ge 76 ]; }; then
    verify_attestation=1
  fi
fi
if [ "$verify_attestation" -eq 0 ]; then
  found_gh=$(gh --version 2>/dev/null | head -n 1 || true)
  if [ "${ZHRN_REQUIRE_ATTESTATION:-}" = "1" ]; then
    echo "error: ZHRN_REQUIRE_ATTESTATION=1 needs gh 2.76.0 or newer to verify the release attestation (found: ${found_gh:-unknown}); upgrade gh" >&2
    exit 1
  fi
  echo "warning: gh is older than 2.76.0 (found: ${found_gh:-unknown}); release attestation not verified, relying on checksums.txt only. Upgrade gh, or set ZHRN_REQUIRE_ATTESTATION=1 to refuse." >&2
fi

case "$(uname -s)" in
  Linux) os="linux" ;;
  Darwin) os="darwin" ;;
  *)
    echo "error: unsupported OS $(uname -s)" >&2
    exit 1
    ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch="amd64" ;;
  arm64 | aarch64) arch="arm64" ;;
  *)
    echo "error: unsupported architecture $(uname -m)" >&2
    exit 1
    ;;
esac

tag="${1:-}"
if [ -z "$tag" ]; then
  rows=$(gh release list --repo "$REPO" --limit 50 --json tagName,name,isDraft,createdAt \
    --jq '[.[] | select(.name | startswith("zhrn ")) | [.isDraft, .createdAt, .tagName] | @tsv] | .[]')
  newest_published_tag=""
  newest_published_at=""
  newest_draft_at=""
  while IFS=$'\t' read -r is_draft created_at row_tag; do
    [ -n "$row_tag" ] || continue
    if [ "$is_draft" = "true" ]; then
      if [[ -z "$newest_draft_at" || "$created_at" > "$newest_draft_at" ]]; then
        newest_draft_at="$created_at"
      fi
    elif [[ -z "$newest_published_at" || "$created_at" > "$newest_published_at" ]]; then
      newest_published_at="$created_at"
      newest_published_tag="$row_tag"
    fi
  done <<<"$rows"
  if [ -z "$newest_published_tag" ]; then
    echo "error: no zhrn release found on $REPO" >&2
    exit 1
  fi
  if [[ -n "$newest_draft_at" && "$newest_draft_at" > "$newest_published_at" ]]; then
    echo "error: release still publishing — retry or pass an explicit tag" >&2
    exit 1
  fi
  tag="$newest_published_tag"
else
  # The CLI was renamed in 0.41.0; earlier releases are titled "zharness X.Y.Z".
  release_name=$(gh release view "$tag" --repo "$REPO" --json name --jq .name)
  case "$release_name" in
    "zharness "*)
      echo "error: release ${tag} (${release_name}) predates the rename: the CLI was renamed to zhrn in 0.41.0; install a zhrn release (0.41.0 or later)" >&2
      exit 1
      ;;
  esac
fi

asset="zhrn_${os}_${arch}.tar.gz"
work_dir=$(mktemp -d)
trap 'rm -rf "$work_dir"' EXIT

echo "installing zhrn ${tag} (${os}/${arch}) from ${REPO}..."
gh release download "$tag" --repo "$REPO" --pattern "$asset" --pattern checksums.txt --dir "$work_dir"

checksum_file="${work_dir}/checksums.txt"
if [ ! -f "$checksum_file" ]; then
  echo "error: release ${tag} does not include checksums.txt; refusing to install unverified asset" >&2
  exit 1
fi

checksum_rows=$(awk -v want="$asset" '{name=$2; sub(/^\*/, "", name); if (name == want) print $1}' "$checksum_file")
checksum_count=$(printf '%s
' "$checksum_rows" | sed '/^$/d' | wc -l | tr -d ' ')
if [ "$checksum_count" != "1" ]; then
  echo "error: checksums.txt must contain exactly one entry for ${asset}; refusing unverified install" >&2
  exit 1
fi
expected_sha256="$checksum_rows"
if command -v sha256sum >/dev/null 2>&1; then
  actual_sha256=$(sha256sum "${work_dir}/${asset}" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  actual_sha256=$(shasum -a 256 "${work_dir}/${asset}" | awk '{print $1}')
else
  echo "error: sha256sum or shasum is required to verify ${asset}" >&2
  exit 1
fi
if [ "$actual_sha256" != "$expected_sha256" ]; then
  echo "error: checksum mismatch for ${asset}; refusing to extract or install" >&2
  exit 1
fi

echo "verified sha256 ${actual_sha256}"

if [ "$verify_attestation" -eq 1 ]; then
  # Immutability first: a mutable release has no attestation to verify, and
  # this message names the actual cause.
  is_immutable=$(gh release view "$tag" --repo "$REPO" --json isImmutable --jq .isImmutable) || is_immutable=""
  if [ "$is_immutable" != "true" ]; then
    echo "error: release ${tag} is not immutable (isImmutable=${is_immutable:-unknown}); refusing to install" >&2
    exit 1
  fi
  if ! gh release verify-asset "$tag" "${work_dir}/${asset}" --repo "$REPO" >&2; then
    echo "error: release attestation verification failed for ${asset} in ${tag}; refusing to install" >&2
    exit 1
  fi
  echo "verified release attestation for ${asset} (immutable release ${tag})"
fi

mkdir -p "$INSTALL_DIR"
tar -xzf "${work_dir}/${asset}" -C "$work_dir" zhrn
install -m 0755 "${work_dir}/zhrn" "${INSTALL_DIR}/zhrn"

echo "installed to ${INSTALL_DIR}/zhrn"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) echo "warning: ${INSTALL_DIR} is not on PATH" >&2 ;;
esac

installed_version="$("${INSTALL_DIR}/zhrn" --version)"
echo "$installed_version"

# An older zhrn earlier on PATH would keep answering;
# fail so the shadowing is fixed. The new binary stays installed.
if command -v zhrn >/dev/null 2>&1; then
  path_version="$(zhrn --version 2>/dev/null || true)"
  if [ "$path_version" != "$installed_version" ]; then
    echo "error: zhrn on PATH is $(command -v zhrn) (${path_version:-unknown}), not ${INSTALL_DIR}/zhrn (${installed_version}); remove or reorder it" >&2
    exit 2
  fi
fi

# A new binary may ship newer playbooks than the repositories it manages.
"${INSTALL_DIR}/zhrn" update --check --all || true
