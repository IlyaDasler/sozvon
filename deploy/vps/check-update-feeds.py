"""Verify electron-builder desktop payloads before upload and again on the VPS."""
import base64
import hashlib
import re
import sys
from pathlib import Path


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
    for name, (size, digest) in entries.items():
        path = directory / name
        if path.stat().st_size != size:
            raise ValueError(f"size mismatch: {path}")
        checksum = hashlib.sha512()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(chunk)
        if base64.b64encode(checksum.digest()).decode() != digest:
            raise ValueError(f"SHA-512 mismatch: {path}")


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
    if sys.argv[1] == "--prune":
        prune(Path(sys.argv[2]), sys.argv[3])
    else:
        version, win_dir, mac_dir = sys.argv[1:]
        verify(version, Path(win_dir), "win")
        verify(version, Path(mac_dir), "mac")
