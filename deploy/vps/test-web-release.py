import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


web = runpy.run_path(str(Path(__file__).with_name("web-release.py")))
install = web["install"]
should_install = web["should_install"]


class WebReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base / "web"
        self.source = self.base / "client" / "renderer"
        for directory in (self.source, self.root):
            (directory / "studio").mkdir(parents=True)
            (directory / "index.html").write_text(
                '<link href="studio/style.css"><script src="app.js"></script><script src="web-refresh.js"></script>',
                encoding="utf-8")
            for name in ("app.js", "web-refresh.js", "studio/style.css"):
                (directory / name).write_text(directory.name, encoding="utf-8")
        (self.source.parent / "package.json").write_text(json.dumps({"version": "4.0.0"}), encoding="utf-8")
        for path in ("updates/win/latest.yml", "updates/mac/latest-mac.yml",
                     ".sozvon-update-4.0.0-123-1/previous/win/latest.yml"):
            file = self.root / path
            file.parent.mkdir(parents=True)
            file.write_text("version: 3.9.5\n", encoding="utf-8")

    def snapshot(self):
        return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_latest_behind_feeds_and_missing_stamp(self):
        self.assertFalse(should_install(self.root, "v3.9.1", True))
        self.assertTrue(should_install(self.root, "v3.9.10", True))
        self.assertTrue(should_install(self.root, "v4.0.0", True))
        (self.root / "updates/mac/latest-mac.yml").write_text("version: 4.0.1\n", encoding="utf-8")
        before = self.snapshot()
        self.assertFalse(should_install(self.root, "v4.0.0", True))
        with self.assertRaisesRegex(ValueError, "downgrade"):
            install(self.source, self.root)
        self.assertEqual(self.snapshot(), before)

    def test_install_then_timer_preserves_feeds_and_staging(self):
        before = self.snapshot()
        install(self.source, self.root)
        after = self.snapshot()
        for path, data in before.items():
            if path.parts[0] == "updates" or path.parts[0].startswith(".sozvon-update-"):
                self.assertEqual(after[path], data)
        self.assertEqual(after[Path("studio/style.css")], b"renderer")
        self.assertEqual(after[Path(".release")].strip(), b"v4.0.0")
        for tag in ("v3.9.1", "v3.9.5", "v4.0.0"):
            self.assertFalse(should_install(self.root, tag, True))

    def test_invalid_source_leaves_live_site_alone(self):
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, "differ"):
            install(self.source, self.root, "v4.0.1")
        (self.source / "studio/style.css").unlink()
        with self.assertRaisesRegex(ValueError, "missing"):
            install(self.source, self.root)
        (self.source / "updates").mkdir()
        with self.assertRaisesRegex(ValueError, "reserved"):
            install(self.source, self.root)
        self.assertEqual(before, self.snapshot())

    def test_private_files_never_replace_live_assets(self):
        before = self.snapshot()
        for name in (".env.local", "backup.db-wal", "signing.key", "report.log", "_audit", "_E2E", "_tools", "_backup"):
            with self.subTest(name=name):
                entry = self.source / "studio" / name
                if name.startswith("_"):
                    entry.mkdir()
                else:
                    entry.write_bytes(b"fixture")
                with self.assertRaisesRegex(ValueError, "reserved web path"):
                    install(self.source, self.root)
                self.assertEqual(self.snapshot(), before)
                self.assertFalse(web["pending_path"](self.root).exists())
                if entry.is_dir():
                    entry.rmdir()
                else:
                    entry.unlink()

    def test_rollback_on_every_replacement(self):
        (self.root / ".release").write_text("v3.9.5\n", encoding="utf-8")
        (self.source / "added.js").write_bytes(b"new")
        before = self.snapshot()
        replace = os.replace
        for fail_at in ("added.js", "app.js", "studio", "web-refresh.js", "index.html", ".release"):
            def fail(source, target):
                if source.parent.name == "candidate" and source.name == fail_at:
                    raise OSError("test failure")
                replace(source, target)
            with self.subTest(fail_at=fail_at), patch.object(os, "replace", fail):
                with self.assertRaisesRegex(OSError, "test failure"):
                    install(self.source, self.root, "v4.0.0")
                self.assertEqual(before, self.snapshot())
                self.assertFalse(list(self.base.glob(".sozvon-web-*")))

    def interrupt(self, parent, filename, mode="install"):
        # Simulate a process disappearing without running Python's finally blocks.
        runner = """
import os, runpy, sys
from pathlib import Path
script, source, root, parent, filename, mode = sys.argv[1:]
web = runpy.run_path(script)
replace = os.replace
def interrupt(src, dst):
    replace(src, dst)
    if src.parent.name == parent and src.name == filename:
        os._exit(73)
os.replace = interrupt
if mode == "install":
    web["install"](Path(source), Path(root))
else:
    web["recover"](Path(root))
"""
        result = subprocess.run([sys.executable, "-c", runner, str(Path(__file__).with_name("web-release.py")),
                                 str(self.source), str(self.root), parent, filename, mode],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 73, result.stderr)

    def test_interrupted_deployment(self):
        (self.source / "added.js").write_bytes(b"new")
        (self.root / "index.html").write_bytes(b"old index")
        for stamped in (False, True):
            if stamped:
                (self.root / ".release").write_bytes(b"v3.9.5")
            before = self.snapshot()
            for parent, name in (("candidate", "added.js"), ("candidate", "app.js"), ("web", "studio"),
                                 ("candidate", "studio"), ("candidate", "index.html"), ("candidate", ".release")):
                with self.subTest(stamped=stamped, parent=parent, name=name):
                    self.interrupt(parent, name)
                    web["recover"](self.root)
                    web["recover"](self.root)
                    self.assertEqual(self.snapshot(), before)
                    self.assertFalse(web["pending_path"](self.root).exists())

    def test_interrupted_recovery(self):
        before = self.snapshot()
        self.interrupt("candidate", ".release")
        self.interrupt("web", "app.js", "recover")
        web["recover"](self.root)
        self.assertEqual(self.snapshot(), before)

    def test_recovery_refuses_independent_edits(self):
        self.interrupt("candidate", "index.html")
        (self.root / "app.js").write_bytes(b"independent changes")
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, "changed independently"):
            web["recover"](self.root)
        self.assertEqual(self.snapshot(), before)
        self.assertTrue(web["pending_path"](self.root).is_dir())

    @unittest.skipUnless(shutil.which("bash") and shutil.which("tar"), "requires Bash and GNU tar")
    def test_timer_and_manual_sync(self):
        # Exercise the shipped scripts with local GitHub responses, a local
        # lock path and a tarball. No network, root or systemd required.
        vps = Path(__file__).parent
        shutil.copyfile(vps / "web-release.py", self.base / "web-release.py")
        for name in ("sync-web.sh", "sozvon-web-sync"):
            script = (vps / name).read_text(encoding="utf-8")
            self.assertIn("/run/sozvon-web-sync.lock", script)
            script = script.replace("/run/sozvon-web-sync.lock", "local.lock")
            (self.base / name).write_bytes(script.encode())
        with tarfile.open(self.base / "source.tar.gz", "w:gz") as archive:
            archive.add(self.source.parent, arcname="sozvon-commit/client")
        harness = r"""
set -eu
flock() { :; }
python3() { "$PYTHON_EXE" "$@"; }
curl() {
  case "${!#}" in
    */releases/latest) printf '{"tag_name":"%s"}' "$TAG_STUB" ;;
    */compare/*) printf '{"status":"%s","base_commit":{"sha":"%s"}}' "$BRANCH_STATUS" "$REV" ;;
    */tar.gz/"$REV") cp source.tar.gz "$7" ;;
    *) exit 99 ;;
  esac
}
script=$1
shift
source "./$script" "$@"
"""
        def run(script="sozvon-web-sync", tag="v4.0.0", status="ahead", success=True):
            result = subprocess.run(["bash", "-c", harness, script, script, "client/renderer"],
                                    cwd=self.base, capture_output=True, text=True, timeout=20,
                                    env={**os.environ, "PYTHON_EXE": Path(sys.executable).as_posix(),
                                         "WEB_ROOT": "web", "TAG_STUB": tag, "REV": "a" * 40,
                                         "BRANCH_STATUS": status})
            self.assertEqual(result.returncode == 0, success, result.stderr)
        before = self.snapshot()
        self.interrupt("candidate", "index.html")
        run(tag="v3.9.1")
        self.assertEqual(before, self.snapshot())
        run(status="diverged", success=False)
        self.assertEqual(before, self.snapshot())
        run()
        stamp = self.root / ".release"
        self.assertEqual(stamp.read_text().strip(), "v4.0.0")
        (self.source / "app.js").write_bytes(b"manual")
        run("sync-web.sh")
        run(tag="v3.9.5")
        self.assertEqual((self.root / "app.js").read_bytes(), b"manual")

    def test_actual_renderer(self):
        renderer = Path(__file__).resolve().parents[2] / "client" / "renderer"
        install(renderer, self.root)
        self.assertEqual((self.root / "index.html").read_bytes(), (renderer / "index.html").read_bytes())
        self.assertTrue((self.root / "studio/interface.js").is_file())


if __name__ == "__main__":
    unittest.main()
