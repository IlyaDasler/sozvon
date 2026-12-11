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
for file in "$win_dir/latest.yml" "$mac_dir/latest-mac.yml"; do
  [[ -s "$file" ]] || { echo "Missing feed: $file" >&2; exit 2; }
  grep -Eq "^version: ['\"]?$version['\"]?$" "$file" || { echo "Feed version mismatch: $file" >&2; exit 2; }
done

python3 - "$version" "$win_dir" "$mac_dir" <<'PY'
import base64, hashlib, os, re, sys
version, win_dir, mac_dir = sys.argv[1:]
def check(directory, manifest):
    text = open(os.path.join(directory, manifest), encoding="utf-8").read()
    entries = []
    current = None
    in_files = False
    for line in text.splitlines():
        if line == "files:":
            in_files = True
            continue
        if in_files and line and not line[0].isspace():
            break
        if not in_files:
            continue
        match = re.match(r"\s+-\s+url:\s*['\"]?([^'\"\s]+)", line)
        if match:
            current = {"url": match.group(1), "sha512": "", "size": 0}
            entries.append(current)
            continue
        if current:
            match = re.match(r"\s+sha512:\s*['\"]?([^'\"\s]+)", line)
            if match: current["sha512"] = match.group(1)
            match = re.match(r"\s+size:\s*(\d+)", line)
            if match: current["size"] = int(match.group(1))
    if not entries:
        raise SystemExit(f"{manifest}: empty files list")
    for item in entries:
        name = item["url"]
        if os.path.basename(name) != name or not re.fullmatch(r"[A-Za-z0-9._-]{1,200}", name):
            raise SystemExit(f"unsafe asset name: {name}")
        path = os.path.join(directory, name)
        if not os.path.isfile(path) or not item["size"] or not item["sha512"]:
            raise SystemExit(f"missing asset metadata/file: {name}")
        if os.path.getsize(path) != item["size"]:
            raise SystemExit(f"size mismatch: {name}")
        digest_hash = hashlib.sha512()
        with open(path, "rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest_hash.update(chunk)
        digest = base64.b64encode(digest_hash.digest()).decode()
        if digest != item["sha512"]:
            raise SystemExit(f"SHA-512 mismatch: {name}")
for directory, manifest in ((win_dir, "latest.yml"), (mac_dir, "latest-mac.yml")):
    check(directory, manifest)
PY

key_file="${RUNNER_TEMP:-$(mktemp -d)}/sozvon-vps-deploy-key"
umask 077
printf '%s\n' "$key_value" > "$key_file"
ssh_dir="$(dirname "$key_file")/sozvon-ssh"
trap 'rm -f "$key_file"; rm -rf "$ssh_dir"' EXIT
mkdir -p "$ssh_dir"
chmod 700 "$ssh_dir"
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
ssh "${ssh_opts[@]}" "$user@$host" "VERSION='$version' PAYLOAD_BYTES='$payload_bytes' bash -s" <<'PREFLIGHT'
set -euo pipefail
version="$VERSION"
root=/opt/sozvon-web/updates
find /tmp -maxdepth 1 -type d -name "sozvon-update-*" -mmin +30 -exec rm -rf -- {} +
find "$(dirname /opt/sozvon-web/updates)" -maxdepth 1 -type d -name ".sozvon-update-*" -mmin +30 -exec rm -rf -- {} +
# Match only explicitly retired assets; keep active feed files and rollback packages.
rm -f "$root/mac"/Sozvon-3.6.2-* "$root/mac"/Sozvon-3.8.6-* "$root/mac"/Sozvon-3.8.7-*
rm -f "$root/win"/Sozvon-Setup-3.5.0.exe.blockmap "$root/win"/Sozvon-Setup-3.5.1.exe.blockmap "$root/win"/Sozvon-Setup-3.5.2.exe.blockmap
rm -f "$root/win"/Sozvon-Setup-3.6.2.exe "$root/win"/Sozvon-Setup-3.6.2.exe.blockmap "$root/win"/Sozvon-Setup-3.8.7.exe "$root/win"/Sozvon-Setup-3.8.7.exe.blockmap
# Keep packages required by the active signed feeds and the documented 3.5.3 download.
# Prune only obsolete versioned app packages before staging the new version.
prune_unreferenced_packages() {
  local directory="$1" manifest="$2" name
  local -a active_assets=()
  mapfile -t active_assets < <(python3 - "$directory/$manifest" <<'PY'
import os, re, sys
path = sys.argv[1]
try:
    text = open(path, encoding="utf-8").read()
except FileNotFoundError:
    raise SystemExit(0)
in_files = False
for line in text.splitlines():
    if line == "files:":
        in_files = True
        continue
    if in_files and line and not line[0].isspace():
        break
    if in_files:
        match = re.match(r"\s+-\s+url:\s*['\"]?([^'\"\s]+)", line)
        if match and os.path.basename(match.group(1)) == match.group(1):
            print(match.group(1))
PY
)
  shopt -s nullglob
  for file in "$directory"/Sozvon-Setup-*.exe "$directory"/Sozvon-Setup-*.exe.blockmap "$directory"/Sozvon-*.dmg "$directory"/Sozvon-*.zip; do
    [[ -f "$file" ]] || continue
    name="$(basename "$file")"
    [[ "$name" == Sozvon-Setup-3.5.3.exe || "$name" == Sozvon-Setup-3.5.3.exe.blockmap || "$name" == Sozvon-3.5.3-* ]] && continue
    if ! printf '%s\n' "${active_assets[@]}" | grep -Fxq -- "$name"; then
      rm -f -- "$file"
      echo "Pruned obsolete update package: $name"
    fi
  done
  shopt -u nullglob
}
prune_unreferenced_packages "$root/win" latest.yml
prune_unreferenced_packages "$root/mac" latest-mac.yml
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

python3 - "$version" "$stage/win" "$stage/mac" <<'PY'
import base64, hashlib, os, re, sys
version, win_dir, mac_dir = sys.argv[1:]
def check(directory, manifest, prefix, suffixes):
    text = open(os.path.join(directory, manifest), encoding="utf-8").read()
    if not re.search(r"^version:\s*['\"]?" + re.escape(version) + r"['\"]?\s*$", text, re.M):
        raise SystemExit(f"{manifest}: version mismatch")
    entries, current, in_files = [], None, False
    for line in text.splitlines():
        if line == "files:":
            in_files = True
            continue
        if in_files and line and not line[0].isspace():
            break
        if not in_files:
            continue
        match = re.match(r"\s+-\s+url:\s*['\"]?([^'\"\s]+)", line)
        if match:
            current = {"url": match.group(1), "sha512": "", "size": 0}
            entries.append(current)
            continue
        if current:
            match = re.match(r"\s+sha512:\s*['\"]?([^'\"\s]+)", line)
            if match: current["sha512"] = match.group(1)
            match = re.match(r"\s+size:\s*(\d+)", line)
            if match: current["size"] = int(match.group(1))
    if not entries: raise SystemExit(f"{manifest}: empty files list")
    for item in entries:
        name = item["url"]
        if os.path.basename(name) != name or not name.startswith(prefix) or not name.endswith(suffixes):
            raise SystemExit(f"unexpected asset name: {name}")
        path = os.path.join(directory, name)
        if not os.path.isfile(path) or not item["size"] or not item["sha512"]:
            raise SystemExit(f"missing asset metadata/file: {name}")
        if os.path.getsize(path) != item["size"]:
            raise SystemExit(f"size mismatch: {name}")
        with open(path, "rb") as stream:
            digest = base64.b64encode(hashlib.sha512(stream.read()).digest()).decode()
        if digest != item["sha512"]: raise SystemExit(f"SHA-512 mismatch: {name}")
check(win_dir, "latest.yml", f"Sozvon-Setup-{version}", (".exe",))
check(mac_dir, "latest-mac.yml", f"Sozvon-{version}-", (".zip", ".dmg"))
PY

actual_public_key="$(openssl pkey -in "$key" -pubout -outform DER | base64 -w0)"
[[ "$actual_public_key" == "$SOZVON_EXPECTED_UPDATE_PUBLIC_KEY" ]] || { echo "VPS update key does not match the client trust key" >&2; exit 1; }

# The existing feeds reference 3.9.1 (Windows) and 3.9.0 (macOS).
# Keep those working rollback payloads and the documented 3.5.3 download;
# prune only explicitly obsolete versions to make room for the incoming assets.
rm -f "$mac"/Sozvon-3.6.2-* "$mac"/Sozvon-3.8.6-* "$mac"/Sozvon-3.8.7-*
rm -f "$win"/Sozvon-Setup-3.5.0.exe.blockmap "$win"/Sozvon-Setup-3.5.1.exe.blockmap "$win"/Sozvon-Setup-3.5.2.exe.blockmap
rm -f "$win"/Sozvon-Setup-3.6.2.exe "$win"/Sozvon-Setup-3.6.2.exe.blockmap "$win"/Sozvon-Setup-3.8.7.exe "$win"/Sozvon-Setup-3.8.7.exe.blockmap

for file in "$stage/win/"*; do
  [[ "$(basename "$file")" == latest.yml ]] || { chmod 0644 "$file"; mv -f -- "$file" "$win/"; }
done
for file in "$stage/mac/"*; do
  [[ "$(basename "$file")" == latest-mac.yml ]] || { chmod 0644 "$file"; mv -f -- "$file" "$mac/"; }
done

sign_manifest() {
  manifest="$1"
  raw="$manifest.sig.raw"
  tmp="$manifest.sig.tmp"
  openssl pkeyutl -sign -inkey "$key" -rawin -in "$manifest" -out "$raw"
  pub="$(mktemp)"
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
rm -rf "$stage"
df -h "$root"
printf 'Published signed Windows and macOS feeds for %s\n' "$version"
REMOTE
rm -f "$key_file"
