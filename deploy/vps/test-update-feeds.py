import base64
import hashlib
import os
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


checker = runpy.run_path(str(Path(__file__).with_name("check-update-feeds.py")))


class FeedTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.win = self.root / "win"
        self.mac = self.root / "mac"
        self.win.mkdir()
        self.mac.mkdir()
        self.blockmap = self.win / "Sozvon-Setup-3.9.5.exe.blockmap"
        self.blockmap.write_bytes(b"map")
        self.old = self.win / "Sozvon-Setup-3.9.4.exe"
        self.write_feed(self.win, "latest.yml", ["Sozvon-Setup-3.9.5.exe"])
        self.write_feed(self.mac, "latest-mac.yml", [
            "Sozvon-3.9.5-x64.zip", "Sozvon-3.9.5-arm64.zip",
            "Sozvon-3.9.5-x64.dmg", "Sozvon-3.9.5-arm64.dmg",
        ])

    def write_feed(self, directory, manifest, names):
        lines = ["version: 3.9.5", "files:"]
        for name in names:
            data = name.encode()
            (directory / name).write_bytes(data)
            digest = base64.b64encode(hashlib.sha512(data).digest()).decode()
            lines.extend([f"  - url: {name}", f"    sha512: {digest}", f"    size: {len(data)}"])
        lines.extend([f"path: {names[0]}", lines[3].strip()])
        (directory / manifest).write_text("\n".join(lines) + "\n", encoding="utf-8")

    def test_complete_and_incomplete_packages(self):
        verify = checker["verify"]
        verify("3.9.5", self.win, "win")
        self.blockmap.unlink()  # Signing replaces the installer and invalidates the block map.
        verify("3.9.5", self.win, "win")
        verify("3.9.5", self.mac, "mac")
        for path in self.mac.glob("*.dmg"):
            path.unlink()
        with self.assertRaises(FileNotFoundError):
            verify("3.9.5", self.mac, "mac")
        installer = self.win / "Sozvon-Setup-3.9.5.exe"
        installer.write_bytes(b"x" * installer.stat().st_size)
        with self.assertRaisesRegex(ValueError, "SHA-512"):
            verify("3.9.5", self.win, "win")

    def test_bad_metadata_or_extra_file_stops_upload(self):
        verify = checker["verify"]
        self.old.touch()
        with self.assertRaisesRegex(ValueError, "unexpected file"):
            verify("3.9.5", self.win, "win")
        self.old.unlink()
        manifest = self.win / "latest.yml"
        original = manifest.read_text(encoding="utf-8")
        for text in [original + "version: 3.9.5\n", original.replace("path: ", "path: wrong-"),
                     original.replace("3.9.5", "3x9x5"), original.replace(".exe", ".zip")]:
            manifest.write_text(text, encoding="utf-8")
            with self.assertRaises(ValueError):
                verify("3.9.5", self.win, "win")

    def test_prune_keeps_current_packages_and_matching_blockmap(self):
        self.old.touch()
        personal = self.win / "Sozvon-Setup-custom.exe"
        personal.touch()
        checker["prune"](self.root, "4.0.0")
        self.assertFalse(self.old.exists())
        self.assertTrue(personal.exists())
        self.assertTrue(self.blockmap.exists())
        for platform in ("win", "mac"):
            _, entries = checker["read_feed"](self.root / platform, platform)
            for name in entries:
                self.assertTrue((self.root / platform / name).exists())

    def test_downgrade_and_broken_second_feed_leave_first_untouched(self):
        self.old.touch()
        with self.assertRaisesRegex(ValueError, "downgrade"):
            checker["prune"](self.root, "3.9.2")
        (self.mac / "latest-mac.yml").write_text("version: 3.9.5\n", encoding="utf-8")
        with self.assertRaises(ValueError):
            checker["prune"](self.root, "4.0.0")
        self.assertTrue(self.old.exists())
        self.assertTrue(self.blockmap.exists())

    @unittest.skipUnless(sys.platform == "linux", "the VPS uses Linux and OpenSSL")
    def test_promote_both_feeds_on_isolated_disk(self):
        # Exercise only the remote signing and promotion block, with temporary
        # keys and paths. No SSH, actual server data or GitHub credentials.
        script = Path(__file__).with_name("publish-update-feeds.sh").read_text(encoding="utf-8")
        promote = script.split("<<'REMOTE'\n", 1)[1].split("\nREMOTE\n", 1)[0]
        promote = promote.replace("root=/opt/sozvon-web/updates", 'root="$TEST_ROOT/live"')
        promote = promote.replace("key=/etc/sozvon-update-signing.key", 'key="$TEST_ROOT/key"')
        self.assertNotIn("/opt/", promote)
        self.assertNotIn("/etc/", promote)
        with tempfile.TemporaryDirectory() as work:
            live = Path(work) / "live"
            for platform in ("win", "mac"):
                (live / platform).mkdir(parents=True)
            key = Path(work) / "key"
            subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", key], check=True)
            public = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"])
            env = {"TEST_ROOT": work, "PATH": os.environ["PATH"],
                   "SOZVON_EXPECTED_UPDATE_PUBLIC_KEY": base64.b64encode(public).decode()}
            subprocess.run(["bash", "-s", "--", "3.9.5", str(self.root)], input=promote,
                           env=env, text=True, check=True, capture_output=True)
            for platform, manifest in [("win", "latest.yml"), ("mac", "latest-mac.yml")]:
                directory = live / platform
                signature = directory / (manifest + ".sig")
                raw = Path(work) / "signature"
                raw.write_bytes(base64.b64decode(signature.read_text()))
                subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-inkey", key,
                                "-in", directory / manifest, "-sigfile", raw], check=True)
                signature.unlink()
                checker["verify"]("3.9.5", directory, platform)


if __name__ == "__main__":
    unittest.main()
