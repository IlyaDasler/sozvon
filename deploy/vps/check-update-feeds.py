"""Verify electron-builder desktop payloads before upload and again on the VPS."""
import base64
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def check_server(version, port=3000, root=None):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("invalid desktop version")
    if int(version.split(".")[0]) < 4:
        return
    check_client(version, port)
    if root is None:
        return
    # The API's advertised latest version can change before either feed.
    # Check the clients actually offered on both platforms during the switch.
    checked = {version}
    for platform in ("win", "mac"):
        directory = root / platform
        if not any(directory.iterdir()):
            continue
        current, _ = read_feed(directory, platform)
        if current not in checked:
            check_client(current, port)
            checked.add(current)


def check_client(version, port):
    # Match the local service in setup.sh. Do not follow redirects or use a
    # proxy: the public site may still have a cached response from another build.
    api = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        api.request("GET", "/api/version", headers={
            "X-Client-Version": version, "User-Agent": "Sozvon/" + version,
        })
        result = api.getresponse()
        if result.status != 200:
            raise ValueError(f"server version check failed (HTTP {result.status})")
        raw = result.read(16385)
        if len(raw) > 16384:
            raise ValueError("oversized server version response")
        policy = json.loads(raw)
    finally:
        api.close()
    if not isinstance(policy, dict) or policy.get("current") != version or policy.get("updateRequired") is not False:
        raise ValueError(f"running API did not accept desktop {version}")
    features = policy.get("capabilities")
    if not isinstance(features, list) or not all(isinstance(item, str) for item in features):
        raise ValueError("deploy the 4.0 server before the desktop update")
    missing = {"room-history-after", "hub-media-packs"} - set(features)
    if missing:
        raise ValueError("running API lacks desktop features: " + ", ".join(sorted(missing)))


def assets(version, platform):
    if platform == "win":
        return {f"Sozvon-Setup-{version}.exe"}
    return {f"Sozvon-{version}-{arch}.{ext}"
            for arch in ("arm64", "x64") for ext in ("zip", "dmg")}


def field(text, key):
    matches = re.findall(r"^" + key + r":[ \t]*([^\n]*)$", text, re.M)
    if len(matches) != 1:
        raise ValueError(f"expected exactly one {key}")
    return matches[0].strip().strip("'\"")


def read_feed(directory, platform):
    manifest = directory / ("latest.yml" if platform == "win" else "latest-mac.yml")
    # client/update-signature.js enforces this limit before parsing release notes.
    if manifest.stat().st_size > 256 * 1024:
        raise ValueError(f"manifest too large for desktop clients: {manifest}")
    text = manifest.read_text(encoding="utf-8")
    version = field(text, "version")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError(f"invalid version in {manifest}")
    if field(text, "files"):
        raise ValueError(f"expected a block list in {manifest}")
    entries = {}
    parts = re.split(r"^files:[ \t]*\n", text, flags=re.M)
    if len(parts) != 2:
        raise ValueError(f"missing files in {manifest}")
    section = parts[1]
    section = re.split(r"^\S", section, maxsplit=1, flags=re.M)[0]
    for item in re.split(r"^[ \t]+-[ \t]+", section, flags=re.M):
        if not item.strip():
            continue
        item = re.sub(r"^[ \t]+", "", item, flags=re.M)
        name = field(item, "url")
        if name in entries:
            raise ValueError(f"duplicate entry in {manifest}: {name}")
        size = int(field(item, "size"))
        digest = field(item, "sha512")
        if size <= 0 or not re.fullmatch(r"[A-Za-z0-9+/]{86}==", digest):
            raise ValueError(f"invalid metadata: {name}")
        entries[name] = (size, digest)
    if set(entries) != assets(version, platform):
        raise ValueError(f"unexpected or incomplete asset list in {manifest}")
    first = next(iter(entries))
    if field(text, "path") != first or field(text, "sha512") != entries[first][1]:
        raise ValueError(f"primary asset mismatch in {manifest}")
    return version, entries


def verify(version, directory, platform):
    actual, entries = read_feed(directory, platform)
    if version != actual:
        raise ValueError(f"expected {version}, got {actual}")
    expected = set(entries)
    expected.add("latest.yml" if platform == "win" else "latest-mac.yml")
    if platform == "win":
        blockmap = directory / f"Sozvon-Setup-{version}.exe.blockmap"
        if blockmap.exists():
            expected.add(blockmap.name)
    for path in directory.iterdir():
        if path.name not in expected or path.is_symlink() or not path.is_file():
            raise ValueError(f"unexpected file: {path}")
    check_payloads(directory, entries)


def check_payloads(directory, entries):
    for name, (size, digest) in entries.items():
        path = directory / name
        payload_stat = path.lstat()
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"invalid payload: {path}")
        if payload_stat.st_size != size:
            raise ValueError(f"size mismatch: {path}")
        checksum = hashlib.sha512()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(chunk)
        if base64.b64encode(checksum.digest()).decode() != digest:
            raise ValueError(f"SHA-512 mismatch: {path}")


def check_cutover(root, version, public_key):
    """Read-only check of live, signed downloads before retiring desktop 3.x."""
    if not re.fullmatch(r"4\.[0-9]+\.[0-9]+", version):
        raise ValueError("expected stable desktop 4.x")
    public_der = base64.b64decode(public_key, validate=True)
    if len(public_der) != 44 or not public_der.startswith(bytes.fromhex("302a300506032b6570032100")):
        raise ValueError("expected Ed25519 public key from desktop")
    with tempfile.TemporaryDirectory() as work:
        key = Path(work) / "public.der"
        key.write_bytes(public_der)
        sig = Path(work) / "signature"
        for platform, manifest in (("win", "latest.yml"), ("mac", "latest-mac.yml")):
            directory = root / platform
            info = directory / manifest
            signature = directory / (manifest + ".sig")
            if info.is_symlink() or signature.is_symlink() or signature.stat().st_size > 4096:
                raise ValueError(f"invalid metadata for {platform}")
            current, entries = read_feed(directory, platform)
            if current != version:
                raise ValueError(f"{platform} still offers {current}")
            sig.write_bytes(base64.b64decode(signature.read_bytes().strip(), validate=True))
            subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER",
                            "-inkey", key, "-in", info, "-sigfile", sig], check=True, capture_output=True)
            check_payloads(directory, entries)


def prune(root, incoming):
    # Never infer an empty active set from an unreadable or incomplete feed.
    # Validate both feeds before removing anything on either platform.
    obsolete = []
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", incoming):
        raise ValueError("invalid target version")
    if all(not any((root / platform).iterdir()) for platform in ("win", "mac")):
        return
    for platform in ("win", "mac"):
        directory = root / platform
        current, entries = read_feed(directory, platform)
        if tuple(map(int, incoming.split("."))) < tuple(map(int, current.split("."))):
            raise ValueError(f"refusing downgrade from {current} to {incoming}")
        keep = set(entries) | assets("3.5.3", platform) | assets(incoming, platform)
        for path in directory.iterdir():
            name = path.name
            if platform == "win" and name.endswith(".exe.blockmap"):
                name = name[:-len(".blockmap")]
            match = re.fullmatch(r"Sozvon-(?:Setup-)?([0-9]+\.[0-9]+\.[0-9]+).*", name)
            if match and name in assets(match[1], platform) and name not in keep:
                obsolete.append(path)
    for path in obsolete:
        path.unlink()
        print(f"Pruned obsolete update package: {path.name}")


if __name__ == "__main__":
    if sys.argv[1] == "--check-cutover":
        root = Path(sys.argv[3] if len(sys.argv) > 3 else "/opt/sozvon-web/updates")
        check_cutover(root, sys.argv[2], os.environ["SOZVON_UPDATE_PUBLIC_KEY"])
        check_server(sys.argv[2], root=root)
    elif sys.argv[1] == "--check-server":
        check_server(sys.argv[2], root=Path(sys.argv[3] if len(sys.argv) > 3 else "/opt/sozvon-web/updates"))
    elif sys.argv[1] == "--prune":
        prune(Path(sys.argv[2]), sys.argv[3])
    else:
        version, win_dir, mac_dir = sys.argv[1:]
        verify(version, Path(win_dir), "win")
        verify(version, Path(mac_dir), "mac")
