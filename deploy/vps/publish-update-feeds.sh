#!/usr/bin/env bash
# Publish validated desktop update feeds to the production VPS.
set -euo pipefail

version="${1:?Usage: publish-update-feeds.sh VERSION WIN_DIR MAC_DIR}"
win_dir="${2:?Windows feed directory is required}"
mac_dir="${3:?macOS feed directory is required}"
host="${VPS_HOST:-135.106.226.12}"
user="${VPS_USER:-root}"
key_value="${VPS_SSH_KEY:?VPS_SSH_KEY is required}"
expected_public_key="${SOZVON_UPDATE_PUBLIC_KEY:?SOZVON_UPDATE_PUBLIC_KEY is required}"

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid version" >&2; exit 2; }
checker="$(dirname "$0")/check-update-feeds.py"
python3 "$checker" "$version" "$win_dir" "$mac_dir"

umask 077
ssh_dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/sozvon-ssh.XXXXXXXX")"
trap 'rm -rf -- "$ssh_dir"' EXIT
key_file="$ssh_dir/deploy-key"
printf '%s\n' "$key_value" > "$key_file"
unset key_value VPS_SSH_KEY
printf '%s\n' '135.106.226.12 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHKLHbbprqXzbs05wbJkZmlp4BuII4lOPVPo6dvpgim3' > "$ssh_dir/known_hosts"
chmod 600 "$ssh_dir/known_hosts"
ssh_opts=(-i "$key_file" -o ConnectTimeout=20 -o ConnectionAttempts=2 -o ServerAliveInterval=15 -o ServerAliveCountMax=3
          -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ssh_dir/known_hosts")

# Estimate the actual staged payload and make room before uploading. Old failed
# runs left staging directories because SCP can fail before the apply step trap.
payload_bytes="$(python3 - "$win_dir" "$mac_dir" <<'PY'
import os, sys
print(sum(os.path.getsize(os.path.join(directory, name))
          for directory in sys.argv[1:]
          for name in os.listdir(directory)
          if os.path.isfile(os.path.join(directory, name))))
PY
)"
# Re-read both refs together. A repair can target an older verified tag on master.
check_source() {
  local refs sha ref master="" tag="" peeled=""
  if ! refs="$(GIT_TERMINAL_PROMPT=0 timeout --kill-after=5s 45s git ls-remote --exit-code origin \
      refs/heads/master "refs/tags/v$version" "refs/tags/v$version^{}")"; then
    echo "Cannot confirm release refs on origin" >&2
    return 1
  fi
  while read -r sha ref; do
    case "$ref" in
      refs/heads/master) master="$sha" ;;
      "refs/tags/v$version") tag="$sha" ;;
      "refs/tags/v$version^{}") peeled="$sha" ;;
    esac
  done <<< "$refs"
  if [[ -z "$tag" || "$master" != "${GITHUB_SHA:?Missing workflow commit}" ||
        "${peeled:-$tag}" != "${VERIFIED_RELEASE_SHA:?Missing verified tag commit}" ]]; then
    echo "master or v$version changed since verification. Stopping before promotion." >&2
    return 1
  fi
}
check_server() {
  ssh "${ssh_opts[@]}" "$user@$host" "python3 - --check-server '$version' /opt/sozvon-web/updates" < "$checker"
}
check_source
check_server
ssh "${ssh_opts[@]}" "$user@$host" "python3 - --prune /opt/sozvon-web/updates '$version'" < "$checker"
ssh "${ssh_opts[@]}" "$user@$host" "PAYLOAD_BYTES='$payload_bytes' bash -s" <<'PREFLIGHT'
set -euo pipefail
root=/opt/sozvon-web/updates
stage_base="$(dirname "$root")"
# Only our versioned upload directories can expire. Never remove the recovery
# copy of an interrupted promotion, even after the next job starts.
for upload in "$stage_base"/.sozvon-update-*; do
  [[ -d "$upload" && ! -L "$upload" && ! -e "$upload/previous" ]] || continue
  [[ "${upload##*/}" =~ ^\.sozvon-update-[0-9]+\.[0-9]+\.[0-9]+-(manual|[0-9]+)-[0-9]+$ ]] || continue
  find "$upload" -maxdepth 0 -type d -mmin +30 -exec rm -rf -- {} +
done
[[ "$(stat -c %d "$stage_base")" == "$(stat -c %d "$root")" ]] || { echo "Staging and update files must share a filesystem" >&2; exit 1; }
required=$((PAYLOAD_BYTES + 67108864))
for path in "$root"; do
  available_kb="$(df -Pk "$path" | awk 'NR==2 {print $4}')"
  available_bytes=$((available_kb * 1024))
  if (( available_bytes < required )); then
    echo "Insufficient free space on $path: need $required bytes, have $available_bytes" >&2
    exit 1
  fi
done
df -h /tmp "$root"
PREFLIGHT
remote_stage="$(dirname /opt/sozvon-web/updates)/.sozvon-update-$version-${GITHUB_RUN_ID:-manual}-${GITHUB_RUN_ATTEMPT:-1}"
ssh "${ssh_opts[@]}" "$user@$host" "mkdir -m 700 '$remote_stage' && mkdir '$remote_stage/win' '$remote_stage/mac'"
# Only retry transfers into this run's private staging directory. Never
# repeat signing or switching live feeds after an uncertain SSH response.
upload_feed() {
  local platform="$1" source="$2" attempt rc
  for attempt in 1 2; do
    echo "Uploading $platform feed (attempt $attempt/2)"
    if timeout --kill-after=20s 12m scp "${ssh_opts[@]}" "$source/"* "$user@$host:$remote_stage/$platform/"; then
      echo "Uploaded $platform feed"
      return 0
    else
      rc=$?
      echo "Failed to upload $platform feed (exit $rc)" >&2
    fi
    if [[ "$attempt" == 1 ]]; then sleep 5; fi
  done
  return "$rc"
}
upload_feed win "$win_dir"
upload_feed mac "$mac_dir"

echo "Validating staged feeds on the server"

ssh "${ssh_opts[@]}" "$user@$host" "python3 - '$version' '$remote_stage/win' '$remote_stage/mac'" < "$checker"

# The backend might have been rolled back during a large upload.
check_server
check_source
ssh "${ssh_opts[@]}" "$user@$host" "SOZVON_EXPECTED_UPDATE_PUBLIC_KEY='$expected_public_key' bash -s -- '$version' '$remote_stage'" <<'REMOTE'
set -euo pipefail
version="$1"
stage="$2"
trap 'rm -rf "$stage"' EXIT
root=/opt/sozvon-web/updates
key=/etc/sozvon-update-signing.key
win="$root/win"
mac="$root/mac"
[[ -r "$key" ]] || { echo "Update signing key is not readable" >&2; exit 1; }

actual_public_key="$(openssl pkey -in "$key" -pubout -outform DER | base64 -w0)"
[[ "$actual_public_key" == "$SOZVON_EXPECTED_UPDATE_PUBLIC_KEY" ]] || { echo "VPS update key does not match the client trust key" >&2; exit 1; }

sign_manifest() {
  manifest="$1"
  raw="$manifest.sig.raw"
  tmp="$manifest.sig.tmp"
  openssl pkeyutl -sign -inkey "$key" -rawin -in "$manifest" -out "$raw"
  pub="$stage/verify-public.pem"
  openssl pkey -in "$key" -pubout -out "$pub"
  openssl pkeyutl -verify -pubin -inkey "$pub" -rawin -in "$manifest" -sigfile "$raw"
  rm -f "$pub"
  base64 -w0 "$raw" > "$tmp"
  printf '\n' >> "$tmp"
  mv -f "$tmp" "$manifest.sig"
  rm -f "$raw"
}
sign_manifest "$stage/win/latest.yml"
sign_manifest "$stage/mac/latest-mac.yml"

# The two feeds share a filesystem with staging. Keep hard links to the old
# files until all four manifest/signature renames have completed. A repeat
# upload of the same version can also replace a live installer or block map.
saved="$stage/previous"
mkdir "$saved" "$saved/win" "$saved/mac"
changed=()
remember() {
  local name="$1" target="$root/$1"
  if [[ -e "$target" || -L "$target" ]]; then
    [[ -f "$target" && ! -L "$target" ]] || return 1
    ln -- "$target" "$saved/$name"
  fi
  changed+=("$name")
}

finish_publish() {
  local status=$? failed=0 name
  trap - EXIT
  trap '' HUP INT TERM
  if (( status != 0 )); then
    for name in "${changed[@]}"; do
      if [[ -f "$saved/$name" ]]; then
        if [[ ! "$saved/$name" -ef "$root/$name" ]]; then
          mv -f -- "$saved/$name" "$root/$name" || failed=1
        fi
      else
        rm -f -- "$root/$name" || failed=1
      fi
    done
    if (( failed )); then
      echo "Could not restore both feeds. Previous files retained at $saved" >&2
      exit 1
    fi
    echo "Publication cancelled. Previous feeds restored." >&2
  fi
  rm -rf -- "$stage"
  exit "$status"
}
trap finish_publish EXIT
trap 'exit 1' HUP INT TERM

blockmap="win/Sozvon-Setup-$version.exe.blockmap"
has_blockmap=0
if [[ -f "$stage/$blockmap" ]]; then has_blockmap=1; fi

# Prepare both signatures before changing any live package, including on retries.
for platform in win mac; do
  for file in "$stage/$platform/"*; do
    case "$file" in
      *.exe|*.exe.blockmap|*.zip|*.dmg)
        remember "$platform/${file##*/}"
        chmod 0644 "$file"
        mv -f -- "$file" "$root/$platform/" ;;
    esac
  done
done

# A repaired release can lack the optional differential map. Never serve
# an old map alongside a replacement installer of the same version.
if [[ "$has_blockmap" == 0 && -e "$root/$blockmap" ]]; then
  remember "$blockmap"
  rm -f -- "$root/$blockmap"
fi

# The previous signatures and manifests must all be restorable before the
# first signature is promoted. Readers reject a mismatched pair mid-swap.
metadata=(win/latest.yml.sig mac/latest-mac.yml.sig win/latest.yml mac/latest-mac.yml)
for name in "${metadata[@]}"; do
  remember "$name"
  chmod 0644 "$stage/$name"
done
for name in "${metadata[@]}"; do
  mv -f -- "$stage/$name" "$root/$name"
done
# Both feeds are committed. A diagnostic failure must not undo the release.
trap - HUP INT TERM
trap 'rm -rf -- "$stage"' EXIT
df -h "$root" || true
printf 'Published signed Windows and macOS feeds for %s\n' "$version"
REMOTE
