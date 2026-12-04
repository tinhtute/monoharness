#!/usr/bin/env bash
set -euo pipefail

SCRIPT_UNDER_TEST="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/install-zhrn.sh"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

BIN_DIR="$ROOT/bin"
PASSED=0
FAILED=0

build_stub_gh() {
  mkdir -p "$BIN_DIR"
  cat >"$BIN_DIR/gh" <<'STUB_EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ -z "${STUB_CALLS_LOG:-}" ] || [ -z "${STUB_RELEASES_TSV:-}" ]; then
  echo "stub gh: STUB_CALLS_LOG and STUB_RELEASES_TSV must be set" >&2
  exit 2
fi
printf 'invoked: gh %s\n' "$*" >>"$STUB_CALLS_LOG"
# Refuse a call that lacks the exact arguments the installer must pass.
require_args() {
  case " $* " in
    *" $STUB_REQUIRED "*) ;;
    *)
      echo "stub gh: missing '$STUB_REQUIRED' in: gh $*" >&2
      exit 2
      ;;
  esac
}
case "${1:-}/${2:-}" in
  --version/)
    printf 'gh version %s (2026-01-01)\nhttps://github.com/cli/cli/releases/tag/v%s\n' "${STUB_GH_VERSION:-2.46.0}" "${STUB_GH_VERSION:-2.46.0}"
    ;;
  release/verify-asset)
    if [ -z "${3:-}" ] || [ ! -f "${4:-}" ]; then
      echo "stub gh: expected: gh release verify-asset <tag> <existing file> ..." >&2
      exit 2
    fi
    STUB_REQUIRED="--repo tinhtute/monoharness" require_args "$@"
    printf 'verify-asset: %s %s\n' "$3" "$(basename "$4")" >>"$STUB_CALLS_LOG"
    if [ "${STUB_VERIFY_MODE:-pass}" != "pass" ]; then
      echo "stub gh: asset does not match any attestation" >&2
      exit 1
    fi
    ;;
  release/view)
    STUB_REQUIRED="--repo tinhtute/monoharness" require_args "$@"
    case " $* " in
      *" --json name "*)
        # The release title a pinned tag resolves to; STUB_RELEASE_NAME overrides.
        printf 'view-name: %s\n' "${3:-}" >>"$STUB_CALLS_LOG"
        echo "${STUB_RELEASE_NAME:-zhrn ${3:-}}"
        ;;
      *)
        STUB_REQUIRED="--json isImmutable" require_args "$@"
        printf 'view-tag: %s\n' "${3:-}" >>"$STUB_CALLS_LOG"
        if [ "${STUB_VIEW_MODE:-pass}" != "pass" ]; then
          echo "stub gh: HTTP 502" >&2
          exit 1
        fi
        echo "${STUB_IMMUTABLE:-true}"
        ;;
    esac
    ;;
  release/list)
    cat "$STUB_RELEASES_TSV"
    ;;
  release/download)
    if [ -z "${3:-}" ]; then
      echo "stub gh: expected: gh release download <tag> ..." >&2
      exit 2
    fi
    printf 'downloaded-tag: %s\n' "$3" >>"$STUB_CALLS_LOG"
    target_dir="" prev_arg=""
    assets=()
    for arg in "$@"; do
      case "$prev_arg" in
        --dir) target_dir="$arg" ;;
        --pattern) assets+=("$arg") ;;
      esac
      prev_arg="$arg"
    done
    if [ -z "$target_dir" ] || [ "${#assets[@]}" -eq 0 ]; then
      echo "stub gh: --dir and --pattern are required" >&2
      exit 2
    fi
    wrote_asset=0 archive_asset=""
    for target_asset in "${assets[@]}"; do
      [ "$target_asset" != "checksums.txt" ] || continue
      payload_dir="$(mktemp -d)"
      printf '#!/usr/bin/env bash\necho "zhrn 9.9.9-test"\n' >"$payload_dir/zhrn"
      chmod +x "$payload_dir/zhrn"
      tar -czf "${target_dir}/${target_asset}" -C "$payload_dir" zhrn
      rm -rf "$payload_dir"
      wrote_asset=1 archive_asset="$target_asset"
    done
    if [ "$wrote_asset" -eq 0 ]; then
      echo "stub gh: no archive asset requested" >&2
      exit 2
    fi
    case "${STUB_CHECKSUM_MODE:-valid}" in
      valid)
        # macOS keeps sha256sum in /sbin, outside the PATH S5/S6 pin; shasum is in /usr/bin.
        if command -v sha256sum >/dev/null 2>&1; then sha_cmd=(sha256sum); else sha_cmd=(shasum -a 256); fi
        (cd "$target_dir" && "${sha_cmd[@]}" ./*.tar.gz | sed "s#  \./#  #" >checksums.txt)
        ;;
      missing)
        rm -f "${target_dir}/checksums.txt"
        ;;
      mismatch)
        printf '%064d  %s\n' 0 "$archive_asset" >"${target_dir}/checksums.txt"
        ;;
      foreign)
        printf '%064d  zhrn_other.tar.gz\n' 0 >"${target_dir}/checksums.txt"
        ;;
      *)
        echo "stub gh: unknown STUB_CHECKSUM_MODE" >&2
        exit 2
        ;;
    esac
    ;;
  *)
    echo "stub gh: unsupported invocation: $*" >&2
    exit 2
    ;;
esac
STUB_EOF
  chmod +x "$BIN_DIR/gh"
}

tsv_row() { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }

count_downloads() { grep -c '^downloaded-tag:' "$1" || true; }

expect_eq() {
  if [ "$2" = "$3" ]; then return 0; fi
  printf '    assert: %s\n      expected: [%s]\n      actual:   [%s]\n' "$1" "$2" "$3" >&2
  return 1
}

expect_ne() {
  if [ "$2" != "$3" ]; then return 0; fi
  printf '    assert: %s\n      value must not equal [%s]\n' "$1" "$3" >&2
  return 1
}

expect_file_has() {
  if grep -Fq -- "$3" "$2"; then return 0; fi
  printf '    assert: %s\n      [%s] missing from %s\n' "$1" "$3" "$2" >&2
  return 1
}

expect_file_lacks() {
  if ! grep -Fq -- "$3" "$2"; then return 0; fi
  printf '    assert: %s\n      [%s] unexpectedly present in %s\n' "$1" "$3" "$2" >&2
  return 1
}

begin_scenario() {
  local sdir="$ROOT/$1"
  mkdir -p "$sdir/install"
  CALLS_LOG="$sdir/calls.log"
  STUB_RELEASES_TSV="$sdir/releases.tsv"
  STUB_CALLS_LOG="$CALLS_LOG"
  INSTALL_OUT="$sdir/out.txt"
  INSTALL_ERR="$sdir/err.txt"
  INSTALL_TARGET_DIR="$sdir/install"
  : >"$CALLS_LOG"
  export STUB_CALLS_LOG STUB_RELEASES_TSV
}

invoke_install() {
  (
    # Install target first: a host zhrn elsewhere on PATH would trip the
    # shadow check (exit 2) that S5 covers on its own.
    export PATH="$INSTALL_TARGET_DIR:$BIN_DIR:$PATH"
    export ZHRN_INSTALL_DIR="$INSTALL_TARGET_DIR"
    bash "$SCRIPT_UNDER_TEST" "$@"
  )
}

scenario_s1_race_draft_newer_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s1"
  { tsv_row true  2026-08-20T10:00:00Z v0.14.0
    tsv_row false 2026-08-18T09:00:00Z v0.13.0
    tsv_row false 2026-07-01T09:00:00Z v0.12.0
  } >"$STUB_RELEASES_TSV"
  invoke_install >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "stderr mentions still publishing" "$INSTALL_ERR" "still publishing" || failures=1
  expect_eq "zero release download calls" 0 "$(count_downloads "$CALLS_LOG")" || failures=1
  return "$failures"
}

scenario_s2_stale_draft_installs_newest_published() {
  local failures=0 exit_code=0
  begin_scenario "s2"
  { tsv_row false 2026-08-18T09:00:00Z v0.13.0
    tsv_row false 2026-07-01T09:00:00Z v0.12.0
    tsv_row true  2026-06-15T09:00:00Z v0.11.9
  } >"$STUB_RELEASES_TSV"
  invoke_install >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_eq "exactly one download" 1 "$(count_downloads "$CALLS_LOG")" || failures=1
  expect_file_has "download targets newest published tag" "$CALLS_LOG" "downloaded-tag: v0.13.0" || failures=1
  expect_file_has "lookup selects only zhrn releases" "$CALLS_LOG" 'startswith("zhrn ")' || failures=1
  expect_file_has "installed binary answers --version" "$INSTALL_OUT" "zhrn 9.9.9-test" || failures=1
  return "$failures"
}

scenario_s3_no_draft_installs_newest_published() {
  local failures=0 exit_code=0
  begin_scenario "s3"
  { tsv_row false 2026-07-01T09:00:00Z v0.12.0
    tsv_row false 2026-08-18T09:00:00Z v0.13.0
  } >"$STUB_RELEASES_TSV"
  invoke_install >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_eq "exactly one download" 1 "$(count_downloads "$CALLS_LOG")" || failures=1
  expect_file_has "download targets newest published tag regardless of row order" "$CALLS_LOG" "downloaded-tag: v0.13.0" || failures=1
  expect_file_has "installed binary answers --version" "$INSTALL_OUT" "zhrn 9.9.9-test" || failures=1
  return "$failures"
}

scenario_s4_explicit_tag_skips_resolution() {
  local failures=0 exit_code=0
  begin_scenario "s4"
  { tsv_row true  2026-08-20T10:00:00Z v0.14.0
    tsv_row false 2026-08-18T09:00:00Z v0.13.0
  } >"$STUB_RELEASES_TSV"
  invoke_install >"$INSTALL_OUT" 2>"$INSTALL_ERR" v0.12.0 || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_file_lacks "zero release list calls" "$CALLS_LOG" "gh release list" || failures=1
  expect_eq "exactly one download" 1 "$(count_downloads "$CALLS_LOG")" || failures=1
  expect_file_has "downloads requested tag" "$CALLS_LOG" "downloaded-tag: v0.12.0" || failures=1
  expect_file_has "pinned tag's release title checked" "$CALLS_LOG" "view-name: v0.12.0" || failures=1
  expect_file_has "installed binary answers --version" "$INSTALL_OUT" "zhrn 9.9.9-test" || failures=1
  return "$failures"
}

scenario_s7_missing_checksums_fails_before_install() {
  local failures=0 exit_code=0
  begin_scenario "s7"
  STUB_CHECKSUM_MODE=missing invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed naming checksums" "$INSTALL_ERR" "does not include checksums.txt" || failures=1
  if [ -e "$INSTALL_TARGET_DIR/zhrn" ]; then
    printf '    assert: archive was not extracted\n      %s unexpectedly exists\n' "$INSTALL_TARGET_DIR/zhrn" >&2
    failures=1
  fi
  return "$failures"
}

scenario_s8_checksum_mismatch_fails_before_install() {
  local failures=0 exit_code=0
  begin_scenario "s8"
  STUB_CHECKSUM_MODE=mismatch invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed on checksum mismatch" "$INSTALL_ERR" "checksum mismatch" || failures=1
  if [ -e "$INSTALL_TARGET_DIR/zhrn" ]; then
    printf '    assert: mismatched archive was not extracted\n      %s unexpectedly exists\n' "$INSTALL_TARGET_DIR/zhrn" >&2
    failures=1
  fi
  return "$failures"
}

scenario_s9_missing_asset_checksum_row_fails_before_install() {
  local failures=0 exit_code=0
  begin_scenario "s9"
  STUB_CHECKSUM_MODE=foreign invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed when the asset row is absent" "$INSTALL_ERR" "exactly one entry" || failures=1
  if [ -e "$INSTALL_TARGET_DIR/zhrn" ]; then
    printf '    assert: unverified archive was not extracted\n      %s unexpectedly exists\n' "$INSTALL_TARGET_DIR/zhrn" >&2
    failures=1
  fi
  return "$failures"
}

installed_binary_absent() {
  if [ -e "$INSTALL_TARGET_DIR/zhrn" ]; then
    printf '    assert: %s\n      %s unexpectedly exists\n' "$1" "$INSTALL_TARGET_DIR/zhrn" >&2
    return 1
  fi
}

# Old gh (< 2.76.0): warn, keep the checksum-only install, never call verify-asset.
expect_old_gh_fallback() {
  local failures=0 exit_code=0
  STUB_GH_VERSION="$1" invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_file_has "warns that attestation is not verified" "$INSTALL_ERR" "older than 2.76.0" || failures=1
  expect_file_has "checksum still verified" "$INSTALL_OUT" "verified sha256" || failures=1
  expect_file_lacks "no verify-asset call" "$CALLS_LOG" "verify-asset:" || failures=1
  expect_file_has "installed binary answers --version" "$INSTALL_OUT" "zhrn 9.9.9-test" || failures=1
  return "$failures"
}

# New gh (>= 2.76.0): checksum, verify-asset and isImmutable all pass before install.
expect_new_gh_verified() {
  local failures=0 exit_code=0
  STUB_GH_VERSION="$1" invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_file_has "checksum still verified" "$INSTALL_OUT" "verified sha256" || failures=1
  expect_file_has "verify-asset checks the downloaded asset" "$CALLS_LOG" "verify-asset: v0.13.0 zhrn_" || failures=1
  expect_file_has "release immutability queried for the tag" "$CALLS_LOG" "view-tag: v0.13.0" || failures=1
  expect_file_lacks "no old-gh warning" "$INSTALL_ERR" "older than 2.76.0" || failures=1
  expect_file_has "installed binary answers --version" "$INSTALL_OUT" "zhrn 9.9.9-test" || failures=1
  return "$failures"
}

scenario_s10_old_gh_warns_and_falls_back() { begin_scenario "s10"; expect_old_gh_fallback 2.46.0; }
scenario_s11_gh_2_75_is_old() { begin_scenario "s11"; expect_old_gh_fallback 2.75.9; }
scenario_s12_gh_2_9_is_old() { begin_scenario "s12"; expect_old_gh_fallback 2.9.0; }
scenario_s13_unparseable_gh_version_is_old() { begin_scenario "s13"; expect_old_gh_fallback DEV; }
scenario_s14_gh_2_76_verifies_attestation() { begin_scenario "s14"; expect_new_gh_verified 2.76.0; }
scenario_s15_gh_2_100_verifies_attestation() { begin_scenario "s15"; expect_new_gh_verified 2.100.0; }
scenario_s16_gh_3_verifies_attestation() { begin_scenario "s16"; expect_new_gh_verified 3.0.0; }

scenario_s17_old_gh_required_attestation_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s17"
  ZHRN_REQUIRE_ATTESTATION=1 STUB_GH_VERSION=2.46.0 invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "names the required gh version" "$INSTALL_ERR" "2.76.0" || failures=1
  expect_file_has "names the opt-in flag" "$INSTALL_ERR" "ZHRN_REQUIRE_ATTESTATION" || failures=1
  expect_eq "zero release download calls" 0 "$(count_downloads "$CALLS_LOG")" || failures=1
  installed_binary_absent "nothing installed" || failures=1
  return "$failures"
}

scenario_s18_new_gh_required_attestation_installs() {
  begin_scenario "s18"
  ZHRN_REQUIRE_ATTESTATION=1 expect_new_gh_verified 2.76.0
}

scenario_s19_verify_asset_failure_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s19"
  STUB_VERIFY_MODE=fail STUB_GH_VERSION=2.76.0 invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed naming attestation" "$INSTALL_ERR" "attestation verification failed" || failures=1
  installed_binary_absent "unattested archive was not installed" || failures=1
  return "$failures"
}

scenario_s20_mutable_release_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s20"
  STUB_IMMUTABLE=false STUB_GH_VERSION=2.76.0 invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed naming immutability" "$INSTALL_ERR" "is not immutable" || failures=1
  expect_file_lacks "immutability is checked before verify-asset" "$CALLS_LOG" "verify-asset:" || failures=1
  installed_binary_absent "archive from a mutable release was not installed" || failures=1
  return "$failures"
}

scenario_s22_release_view_failure_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s22"
  STUB_VIEW_MODE=fail STUB_GH_VERSION=2.76.0 invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed naming immutability" "$INSTALL_ERR" "is not immutable (isImmutable=unknown)" || failures=1
  installed_binary_absent "archive was not installed when gh release view failed" || failures=1
  return "$failures"
}

scenario_s21_new_gh_keeps_checksum_check() {
  local failures=0 exit_code=0
  begin_scenario "s21"
  STUB_CHECKSUM_MODE=mismatch STUB_GH_VERSION=2.76.0 invoke_install v0.13.0 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "fails closed on checksum mismatch" "$INSTALL_ERR" "checksum mismatch" || failures=1
  installed_binary_absent "mismatched archive was not installed" || failures=1
  return "$failures"
}

scenario_s23_pre_rename_tag_refuses() {
  local failures=0 exit_code=0
  begin_scenario "s23"
  STUB_RELEASE_NAME="zharness 0.40.1" invoke_install cli/v0.40.1 >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_ne "exit code must be non-zero" "$exit_code" "0" || failures=1
  expect_file_has "names the rename" "$INSTALL_ERR" "renamed to zhrn in 0.41.0" || failures=1
  expect_file_has "tells the user to install a zhrn release" "$INSTALL_ERR" "install a zhrn release" || failures=1
  expect_eq "zero release download calls" 0 "$(count_downloads "$CALLS_LOG")" || failures=1
  installed_binary_absent "nothing installed" || failures=1
  return "$failures"
}

invoke_install_with_path() {
  (
    export PATH="$1:$BIN_DIR:/usr/bin:/bin"
    export ZHRN_INSTALL_DIR="$INSTALL_TARGET_DIR"
    bash "$SCRIPT_UNDER_TEST" v0.13.0
  )
}

scenario_s5_shadowed_binary_fails() {
  local failures=0 exit_code=0 stale_dir="$ROOT/s5-stale"
  begin_scenario "s5"
  mkdir -p "$stale_dir"
  printf '#!/usr/bin/env bash\necho "zhrn 0.0.1-stale"\n' >"$stale_dir/zhrn"
  chmod +x "$stale_dir/zhrn"
  invoke_install_with_path "$stale_dir:$INSTALL_TARGET_DIR" >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 2 "$exit_code" || failures=1
  expect_file_has "fails naming the shadowing binary" "$INSTALL_ERR" "error: zhrn on PATH is $stale_dir/zhrn (zhrn 0.0.1-stale)" || failures=1
  if [ ! -x "$INSTALL_TARGET_DIR/zhrn" ]; then
    printf '    assert: installed binary stays in place\n      %s missing or not executable\n' "$INSTALL_TARGET_DIR/zhrn" >&2
    failures=1
  fi
  return "$failures"
}

scenario_s6_unshadowed_binary_silent() {
  local failures=0 exit_code=0
  begin_scenario "s6"
  invoke_install_with_path "$INSTALL_TARGET_DIR" >"$INSTALL_OUT" 2>"$INSTALL_ERR" || exit_code=$?
  expect_eq "exit code" 0 "$exit_code" || failures=1
  expect_file_lacks "no shadow error" "$INSTALL_ERR" "zhrn on PATH" || failures=1
  return "$failures"
}

run_scenario() {
  local label="$1" scenario_fn="$2" rc=0
  printf -- '-- %s\n' "$label"
  "$scenario_fn" || rc=$?
  if [ "$rc" -eq 0 ]; then
    printf 'PASS: %s\n' "$label"
    PASSED=$((PASSED + 1))
  else
    printf 'FAIL: %s\n' "$label"
    FAILED=$((FAILED + 1))
  fi
  return 0
}

main() {
  # Safety: every scenario installs into ZHRN_INSTALL_DIR. If the script
  # under test predates that override, S2-S4 would install into the real
  # ~/.local/bin and clobber the live binary - refuse instead.
  if ! grep -q 'ZHRN_INSTALL_DIR' "$SCRIPT_UNDER_TEST"; then
    echo "error: $(basename "$SCRIPT_UNDER_TEST") lacks ZHRN_INSTALL_DIR support; refusing to run (it would install into the real ~/.local/bin)" >&2
    exit 2
  fi
  build_stub_gh
  printf '== regression suite for %s ==\n' "$(basename "$SCRIPT_UNDER_TEST")"
  run_scenario "S1 race: newest draft newer than newest published -> refuse before download" scenario_s1_race_draft_newer_refuses
  run_scenario "S2 stale draft older than newest published -> install proceeds" scenario_s2_stale_draft_installs_newest_published
  run_scenario "S3 no drafts -> install newest published" scenario_s3_no_draft_installs_newest_published
  run_scenario "S4 explicit tag -> skip resolution, download requested tag" scenario_s4_explicit_tag_skips_resolution
  run_scenario "S5 older zhrn earlier on PATH -> fail (exit 2) with its path, binary stays installed" scenario_s5_shadowed_binary_fails
  run_scenario "S6 installed zhrn first on PATH -> no shadow error" scenario_s6_unshadowed_binary_silent
  run_scenario "S7 missing checksums -> fail closed before extraction" scenario_s7_missing_checksums_fails_before_install
  run_scenario "S8 checksum mismatch -> fail closed before extraction" scenario_s8_checksum_mismatch_fails_before_install
  run_scenario "S9 no checksum row for asset -> fail closed before extraction" scenario_s9_missing_asset_checksum_row_fails_before_install
  run_scenario "S10 gh 2.46.0 -> warn, checksum-only install, no verify-asset" scenario_s10_old_gh_warns_and_falls_back
  run_scenario "S11 gh 2.75.9 -> old path (needs 2.76.0 for isImmutable)" scenario_s11_gh_2_75_is_old
  run_scenario "S12 gh 2.9.0 -> old path (numeric, not lexical, compare)" scenario_s12_gh_2_9_is_old
  run_scenario "S13 unparseable gh version -> old path" scenario_s13_unparseable_gh_version_is_old
  run_scenario "S14 gh 2.76.0 -> verify-asset and isImmutable required, install" scenario_s14_gh_2_76_verifies_attestation
  run_scenario "S15 gh 2.100.0 -> attestation path (numeric compare)" scenario_s15_gh_2_100_verifies_attestation
  run_scenario "S16 gh 3.0.0 -> attestation path" scenario_s16_gh_3_verifies_attestation
  run_scenario "S17 gh 2.46.0 + ZHRN_REQUIRE_ATTESTATION=1 -> refuse before download" scenario_s17_old_gh_required_attestation_refuses
  run_scenario "S18 gh 2.76.0 + ZHRN_REQUIRE_ATTESTATION=1 -> install" scenario_s18_new_gh_required_attestation_installs
  run_scenario "S19 gh 2.76.0, verify-asset fails -> refuse before install" scenario_s19_verify_asset_failure_refuses
  run_scenario "S20 gh 2.76.0, release not immutable -> refuse before install" scenario_s20_mutable_release_refuses
  run_scenario "S21 gh 2.76.0, checksum mismatch -> still refused" scenario_s21_new_gh_keeps_checksum_check
  run_scenario "S22 gh 2.76.0, gh release view fails -> refuse before install" scenario_s22_release_view_failure_refuses
  run_scenario "S23 pinned pre-rename tag (release titled zharness) -> refuse before download" scenario_s23_pre_rename_tag_refuses
  printf 'summary: %d passed, %d failed\n' "$PASSED" "$FAILED"
  [ "$FAILED" -eq 0 ]
}

main
