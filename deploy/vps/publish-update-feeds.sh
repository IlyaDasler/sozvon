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
ssh_opts=(-i "$key_file" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ssh_dir/known_hosts")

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
ssh "${ssh_opts[@]}" "$user@$host" "python3 - --prune /opt/sozvon-web/updates '$version'" < "$checker"
ssh "${ssh_opts[@]}" "$user@$host" "PAYLOAD_BYTES='$payload_bytes' bash -s" <<'PREFLIGHT'
set -euo pipefail
root=/opt/sozvon-web/updates
find /tmp -maxdepth 1 -type d -name "sozvon-update-*" -mmin +30 -exec rm -rf -- {} +
find "$(dirname /opt/sozvon-web/updates)" -maxdepth 1 -type d -name ".sozvon-update-*" -mmin +30 -exec rm -rf -- {} +
stage_base="$(dirname "$root")"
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
scp "${ssh_opts[@]}" "$win_dir/"* "$user@$host:$remote_stage/win/"
scp "${ssh_opts[@]}" "$mac_dir/"* "$user@$host:$remote_stage/mac/"

ssh "${ssh_opts[@]}" "$user@$host" "python3 - '$version' '$remote_stage/win' '$remote_stage/mac'" < "$checker"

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

# Prepare both signatures before changing any live package, including on retries.
for platform in win mac; do
  for file in "$stage/$platform/"*; do
    case "$file" in
      *.exe|*.exe.blockmap|*.zip|*.dmg)
        chmod 0644 "$file"
        mv -f -- "$file" "$root/$platform/" ;;
    esac
  done
done

# Publish signature first and each manifest last so clients fail closed during
# the very short promotion window instead of accepting a mismatched pair.
install -m 0644 "$stage/win/latest.yml.sig" "$win/latest.yml.sig.next"
install -m 0644 "$stage/mac/latest-mac.yml.sig" "$mac/latest-mac.yml.sig.next"
install -m 0644 "$stage/win/latest.yml" "$win/latest.yml.next"
install -m 0644 "$stage/mac/latest-mac.yml" "$mac/latest-mac.yml.next"
mv -f "$win/latest.yml.sig.next" "$win/latest.yml.sig"
mv -f "$mac/latest-mac.yml.sig.next" "$mac/latest-mac.yml.sig"
mv -f "$win/latest.yml.next" "$win/latest.yml"
mv -f "$mac/latest-mac.yml.next" "$mac/latest-mac.yml"
df -h "$root"
printf 'Published signed Windows and macOS feeds for %s\n' "$version"
REMOTE
