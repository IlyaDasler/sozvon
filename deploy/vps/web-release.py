"""Install the renderer without touching the desktop feeds or their staging area."""
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path


def version(tag):
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag):
        raise ValueError(f"invalid web version: {tag[:50]!r}")
    return tuple(map(int, tag[1:].split(".")))


def current_versions(root):
    stamp = root / ".release"
    if stamp.is_file():
        yield stamp.read_text(encoding="utf-8").strip()
    for path in ("win/latest.yml", "mac/latest-mac.yml"):
        manifest = root / "updates" / path
        if manifest.is_file():
            matches = re.findall(r"^version:[ \t]*['\"]?([0-9]+\.[0-9]+\.[0-9]+)['\"]?[ \t]*$",
                                 manifest.read_text(encoding="utf-8"), re.M)
            if len(matches) != 1:
                raise ValueError(f"missing or ambiguous version in {manifest}")
            yield "v" + matches[0]


def should_install(root, tag, automatic):
    target = version(tag)
    current = list(current_versions(root))
    if any(version(item) > target for item in current):
        if automatic:
            return False
        raise ValueError(f"refusing web downgrade to {tag}")
    if automatic and (root / "index.html").exists() and not current:
        raise ValueError("unknown installed version, use sync-web.sh from a verified checkout")
    return not (automatic and (root / "index.html").is_file() and (root / ".release").is_file() and current[0] == tag)


def check_source(source):
    for item in source.rglob("*"):
        if item.is_symlink() or not (item.is_dir() or item.is_file()):
            raise ValueError(f"unexpected renderer entry: {item}")
        name = item.name.lower()
        if (name.startswith(".") or name == "updates" or
                re.match(r"^(?:_tools|_backup|_e2e|_audit|e2e-logs)(?:$|[-_.])", name) or
                re.search(r"\.(?:pem|pfx|p12|key|log|bak|sqlite3?|db)(?:$|-(?:wal|shm|journal)$)", name)):
            raise ValueError(f"reserved web path: {item}")
    html = (source / "index.html").read_text(encoding="utf-8")
    assets = re.findall(r'<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"', html)
    if "app.js" not in assets or "web-refresh.js" not in assets:
        raise ValueError("incomplete web client")
    for name in assets:
        file = source / name
        if source not in file.resolve().parents or not file.is_file() or not file.stat().st_size:
            raise ValueError(f"missing or invalid web asset: {name}")


def pending_path(root):
    return root.parent / ("." + root.name + ".sozvon-web-pending")


def file_identity(path):
    stat = path.stat()
    return [stat.st_ino, stat.st_size, stat.st_mtime_ns]


def recover(root):
    # Both callers hold the same flock. The pending directory exists only
    # from the first possible change until the entire release has committed.
    root = root.resolve()
    pending = pending_path(root)
    if pending.is_symlink():
        raise ValueError("unexpected web recovery link")
    if not pending.exists():
        return
    if not pending.is_dir() or not root.is_dir():
        raise ValueError("invalid web recovery directory")
    if os.name == "posix" and (pending.stat().st_uid != os.geteuid() or pending.stat().st_mode & 0o077):
        raise ValueError("unexpected web recovery owner or permissions")
    previous, candidate = pending / "previous", pending / "candidate"
    for folder in (candidate, previous):
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError("invalid recovery contents")
    manifest = pending / "journal.json"
    if manifest.is_symlink() or not manifest.is_file():
        raise ValueError("invalid recovery journal")
    journal = json.loads(manifest.read_text(encoding="utf-8"))
    if journal.get("root") != str(root) or not isinstance(journal.get("entries"), dict):
        raise ValueError("unexpected web recovery journal")
    actions = []
    for name, identity in journal["entries"].items():
        if (Path(name).name != name or not name or name.lower() == "updates" or
                (name.startswith(".") and name != ".release")):
            raise ValueError("invalid recovery path")
        live, saved, staged = root / name, previous / name, candidate / name
        if any(p.is_symlink() for p in (live, saved, staged)):
            raise ValueError("unexpected link during recovery")
        if not staged.exists():
            if not live.exists() or file_identity(live) != identity:
                raise ValueError(f"web file changed independently: {name}")
            actions.append((live, staged))
        elif saved.exists() and live.exists():
            if not os.path.samefile(saved, live):
                raise ValueError(f"web file changed independently: {name}")
            continue
        if saved.exists():
            actions.append((saved, live))
    # Repeating this after interruption is safe: once moved back to candidate,
    # an item is never treated as installed again.
    for source, target in actions:
        os.replace(source, target)
    # Retire the journal atomically before deleting the recovery files.
    with tempfile.TemporaryDirectory(prefix=".sozvon-web-", dir=root.parent) as cleanup:
        os.rename(pending, Path(cleanup) / "restored")
    print("Restored interrupted web deployment")


def install(source, root, expected=None):
    source, root = source.resolve(), root.resolve()
    if root == root.parent or source in root.parents or root in source.parents or source == root:
        raise ValueError("invalid or overlapping web directories")
    recover(root)
    tag = "v" + json.loads((source.parent / "package.json").read_text(encoding="utf-8"))["version"]
    if expected is not None and tag != expected:
        raise ValueError("tag and package version differ")
    if not should_install(root, tag, expected is not None):
        return
    root.mkdir(exist_ok=True, parents=True)
    # Sibling staging keeps partial files and the recovery copy outside Caddy.
    staging = Path(tempfile.mkdtemp(prefix=".sozvon-web-", dir=root.parent))
    previous = staging / "previous"
    candidate = staging / "candidate"
    pending = pending_path(root)
    try:
        if staging.stat().st_dev != root.stat().st_dev:
            raise ValueError("web root and staging must share a filesystem")
        shutil.copytree(source, candidate, symlinks=True)
        check_source(candidate)
        (candidate / ".release").write_text(tag + "\n", encoding="utf-8")
        previous.mkdir()
        # Never enumerate or delete unrelated paths in the shared web root.
        entries = sorted(candidate.iterdir(), key=lambda p: (p.name == ".release", p.name == "index.html"))
        if not should_install(root, tag, expected is not None):
            return
        if any((root / item.name).is_symlink() for item in entries):
            raise ValueError("unexpected web link")
        journal = {"root": str(root), "entries": {item.name: file_identity(item) for item in entries}}
        (staging / "journal.json").write_text(json.dumps(journal), encoding="utf-8")
        os.rename(staging, pending)
        try:
            for name in journal["entries"]:
                item = pending / "candidate" / name
                live = root / name
                if live.is_symlink():
                    raise ValueError(f"unexpected web link: {live}")
                if live.exists():
                    saved = pending / "previous" / name
                    # Keep regular files continuously available, especially index.html and .release.
                    if live.is_file() and item.is_file():
                        os.link(live, saved)
                    elif live.is_dir() and item.is_dir():
                        os.replace(live, saved)
                    else:
                        raise ValueError(f"unexpected web entry: {live}")
                os.replace(item, live)
            # A single rename commits the deployment, including the marker.
            os.rename(pending, staging)
        except BaseException:
            recover(root)
            raise
        print(f"Web client installed: {tag}")
    finally:
        if staging.exists():
            shutil.rmtree(staging)


if __name__ == "__main__":
    if sys.argv[1] == "--recover":
        recover(Path(sys.argv[2]))
        sys.exit(0)
    if sys.argv[1] == "--check":
        sys.exit(0 if should_install(Path(sys.argv[2]), sys.argv[3], True) else 3)
    install(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else None)
