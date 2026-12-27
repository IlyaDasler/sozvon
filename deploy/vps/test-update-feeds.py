import base64
import hashlib
import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread


checker = runpy.run_path(str(Path(__file__).with_name("check-update-feeds.py")))


class ServerCompatibilityTest(unittest.TestCase):
    def test_running_api_before_publishing(self):
        requests = []
        policy = {"latest": "3.9.5", "current": "4.0.0", "updateRequired": False,
                  "capabilities": ["room-history-after", "hub-media-packs"]}
        status, response = 200, json.dumps(policy).encode()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, self.headers["X-Client-Version"], self.headers["User-Agent"]))
                self.send_response(status)
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)

            def log_message(self, *args):
                pass

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            thread.start()
            try:
                check = checker["check_server"]
                check("3.9.5", server.server_port)
                self.assertEqual(requests, [])
                check("4.0.0", server.server_port)
                self.assertEqual(requests, [("/api/version", "4.0.0", "Sozvon/4.0.0")])
                for change in [
                    {"latest": "4.0.0", "capabilities": None},
                    {"capabilities": ["hub-media-packs"]},
                    {"capabilities": ["room-history-after"]},
                    {"capabilities": "room-history-after hub-media-packs"},
                    {"current": "3.9.5"}, {"updateRequired": True},
                ]:
                    response = json.dumps({**policy, **change}).encode()
                    with self.subTest(change=change), self.assertRaises(ValueError):
                        check("4.0.0", server.server_port)
                for status, response in [(503, b""), (302, b""), (200, b"{"), (200, b" " * 16385)]:
                    with self.subTest(status=status), self.assertRaises(ValueError):
                        check("4.0.0", server.server_port)
            finally:
                server.shutdown()
                thread.join()

    @unittest.skipUnless(shutil.which("bash"), "requires Bash")
    def test_upload_retries_only_staging_and_stops_before_promotion(self):
        script = Path(__file__).with_name("publish-update-feeds.sh").read_text(encoding="utf-8")
        transfer = script[script.index("upload_feed() {"):script.index('echo "Validating staged')]
        self.assertNotIn("ssh ", transfer)
        harness = r"""
set -eu
user=test host=invalid remote_stage=/stage ssh_opts=(-o BatchMode=yes)
win_dir=win mac_dir=mac
sleep() { :; }
timeout() {
  [[ "$1 $2 $3" == '--kill-after=20s 12m scp' ]] || exit 99
  echo "transfer ${!#}"
  if [[ "${!#}" == */win/ ]]; then
    (( ++attempts > 1 )) || return 124
  else
    return "$MAC_RESULT"
  fi
}
attempts=0
"""
        for code in (0, 255):
            result = subprocess.run(["bash", "-c", harness + transfer + 'echo promote'],
                                    capture_output=True, text=True, env={**os.environ, "MAC_RESULT": str(code)})
            self.assertEqual(result.returncode, code, result.stderr)
            self.assertEqual(result.stdout.count("transfer test@invalid:/stage/win/"), 2)
            self.assertEqual(result.stdout.count("transfer test@invalid:/stage/mac/"), 2 if code else 1)
            self.assertEqual("promote" in result.stdout, code == 0)

    @unittest.skipUnless(shutil.which("bash"), "requires Bash")
    def test_release_ref_checks(self):
        script = Path(__file__).with_name("publish-update-feeds.sh").read_text(encoding="utf-8")
        check = script[script.index("check_source() {"):script.index("check_server() {")]
        harness = r"""
set -eu
version=3.9.5
GITHUB_SHA=master_commit
VERIFIED_RELEASE_SHA=release_commit
timeout() {
  [[ "$*" == '--kill-after=5s 45s git ls-remote --exit-code origin refs/heads/master refs/tags/v3.9.5 refs/tags/v3.9.5^{}' ]] || return 99
  printf '%s\n' "$REFS"
  return "$RC"
}
"""
        master = "master_commit\trefs/heads/master\n"
        tag = "release_commit\trefs/tags/v3.9.5\n"
        annotated = "tag_object\trefs/tags/v3.9.5\nrelease_commit\trefs/tags/v3.9.5^{}\n"
        for refs, code, ok in (
            (master + tag, 0, True), (master + annotated, 0, True),
            (master.replace("refs/heads/master", "refs/heads/stage") + tag, 0, False),
            (master + tag, 124, False), (master, 0, False), (tag, 0, False),
            (master.replace("master_commit", "changed") + annotated, 0, False),
            (master + tag.replace("release_commit", "changed"), 0, False),
            (master + annotated.replace("release_commit", "changed"), 0, False),
        ):
            with self.subTest(refs=refs, code=code):
                result = subprocess.run(["bash", "-c", harness + check + "check_source\necho promote"],
                                        capture_output=True, text=True, timeout=10,
                                        env={**os.environ, "REFS": refs, "RC": str(code)})
                self.assertEqual(result.returncode == 0, ok, result.stderr)
                self.assertEqual("promote" in result.stdout, ok)

    def test_checks_before_prune_and_again_after_upload(self):
        script = Path(__file__).with_name("publish-update-feeds.sh").read_text(encoding="utf-8")
        first, last = script.index("\ncheck_server\n"), script.rindex("\ncheck_server\n")
        self.assertIn("--check-server '$version' /opt/sozvon-web/updates", script)
        self.assertLess(first, script.index("--prune"))
        self.assertLess(script.rindex("scp "), last)
        self.assertLess(last, script.index("<<'REMOTE'"))
        self.assertLess(script.index("\ncheck_source\n"), first)
        self.assertLess(last, script.rindex("\ncheck_source\n"))
        self.assertLess(script.rindex("\ncheck_source\n"), script.index("<<'REMOTE'"))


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

    @unittest.skipUnless(shutil.which("openssl"), "requires OpenSSL")
    def test_cutover_requires_both_signed_feeds_and_matching_files(self):
        check = checker["check_cutover"]
        key = self.root / "fixture.key"
        subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", key], check=True)
        public = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"])
        trust = base64.b64encode(public).decode()
        with self.assertRaises(ValueError):
            check(self.root, "3.9.5", trust)
        for directory, name in [(self.win, "latest.yml"), (self.mac, "latest-mac.yml")]:
            manifest = directory / name
            manifest.write_text(manifest.read_text().replace("3.9.5", "4.0.0"))
            for payload in directory.glob("Sozvon-*"):
                shutil.copyfile(payload, directory / payload.name.replace("3.9.5", "4.0.0"))
            raw = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-inkey", key, "-rawin", "-in", manifest])
            signature = directory / (name + ".sig")
            signature.write_bytes(base64.b64encode(raw))
            if directory == self.win:
                with self.assertRaises((ValueError, FileNotFoundError)):
                    check(self.root, "4.0.0", trust)
        check(self.root, "4.0.0", trust)
        payload = self.mac / "Sozvon-4.0.0-arm64.zip"
        payload.write_bytes(b"X" * payload.stat().st_size)
        with self.assertRaisesRegex(ValueError, "SHA-512"):
            check(self.root, "4.0.0", trust)
        signature.write_bytes(base64.b64encode(bytes(64)))
        with self.assertRaises(subprocess.CalledProcessError):
            check(self.root, "4.0.0", trust)

    def test_server_must_accept_live_desktops_during_rollout(self):
        requests = []
        reject = None

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                version = self.headers["X-Client-Version"]
                requests.append((version, self.headers["User-Agent"]))
                policy = {"latest": "4.0.0", "current": version, "updateRequired": version == reject,
                          "capabilities": ["room-history-after", "hub-media-packs"]}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(policy).encode())

            def log_message(self, *args):
                pass

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            thread.start()
            try:
                check = checker["check_server"]
                check("4.0.0", server.server_port, self.root)
                self.assertEqual(requests, [("4.0.0", "Sozvon/4.0.0"), ("3.9.5", "Sozvon/3.9.5")])
                # If the two channels differ, both sets of installed clients matter.
                manifest = self.mac / "latest-mac.yml"
                text = manifest.read_text(encoding="utf-8").replace("3.9.5", "3.9.4")
                manifest.write_text(text, encoding="utf-8")
                for reject in ["3.9.4", "3.9.5"]:
                    with self.subTest(reject=reject), self.assertRaisesRegex(ValueError, "did not accept desktop " + reject):
                        check("4.0.0", server.server_port, self.root)
            finally:
                server.shutdown()
                thread.join()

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

    def test_updater_manifest_size_limit_is_checked_before_upload(self):
        for directory, platform, name in [(self.win, "win", "latest.yml"), (self.mac, "mac", "latest-mac.yml")]:
            manifest = directory / name
            header = manifest.read_bytes() + b"releaseNotes: "
            manifest.write_bytes(header.ljust(256 * 1024, b"a"))
            checker["verify"]("3.9.5", directory, platform)
            manifest.write_bytes(manifest.read_bytes() + b"b")
            with self.assertRaisesRegex(ValueError, "manifest too large"):
                checker["verify"]("3.9.5", directory, platform)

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

    @unittest.skipUnless(sys.platform == "linux" or (sys.platform == "win32" and shutil.which("bash")),
                         "requires Bash")
    def test_preflight_leaves_rollback_and_unrelated_paths(self):
        script = Path(__file__).with_name("publish-update-feeds.sh").read_text(encoding="utf-8")
        cleanup = script.split("<<'PREFLIGHT'\n", 1)[1].split('[[ "$(stat', 1)[0]
        cleanup = cleanup.replace("root=/opt/sozvon-web/updates", 'root="$TEST_ROOT/live"')
        self.assertNotIn("/opt/", cleanup)
        self.assertNotIn("/tmp", cleanup)
        with tempfile.TemporaryDirectory() as work:
            protected = Path(work) / ".sozvon-update-4.0.0-123-1"
            (protected / "previous").mkdir(parents=True)
            unknown = Path(work) / ".sozvon-update-photos"
            old = Path(work) / ".sozvon-update-4.0.0-123-2"
            new = Path(work) / ".sozvon-update-4.0.0-123-3"
            for target in [old, new, unknown]:
                target.mkdir()
            for target in [old, protected, unknown]:
                os.utime(target, (1000000000, 1000000000))
            result = subprocess.run(["bash", "-s"], input=cleanup.encode(), timeout=10,
                                    env={**os.environ, "TEST_ROOT": Path(work).as_posix()}, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(old.exists())
            self.assertTrue(new.exists())
            self.assertTrue((protected / "previous").exists())
            self.assertTrue(unknown.exists())

    @unittest.skipUnless(sys.platform == "linux" or (sys.platform == "win32" and shutil.which("bash")
                         and shutil.which("openssl")), "requires Bash and OpenSSL")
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
            env = {"TEST_ROOT": Path(work).as_posix(), "PATH": os.environ["PATH"],
                   "SOZVON_EXPECTED_UPDATE_PUBLIC_KEY": base64.b64encode(public).decode()}
            if sys.platform == "win32":
                env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]

            def run_promotion(stage, script):
                return subprocess.run(["bash", "-s", "--", "3.9.5", stage.as_posix()], input=script.encode(),
                                      env=env, capture_output=True, timeout=30)

            def contents():
                return {p.relative_to(live): p.read_bytes() for p in live.rglob("*") if p.is_file()}

            # Simulate both an upgrade and a retry replacing a previously live file.
            for relative in ["win/latest.yml", "win/latest.yml.sig", "mac/latest-mac.yml",
                             "mac/latest-mac.yml.sig", "win/Sozvon-Setup-3.9.5.exe",
                             "mac/Sozvon-3.9.5-x64.zip", "mac/Sozvon-3.9.4-arm64.zip", "win/Sozvon-Setup-3.9.5.exe.blockmap"]:
                (live / relative).write_bytes(("prior-" + relative).encode())
            previous = contents()
            for stop in ["win/latest.yml.sig", "mac/latest-mac.yml.sig", "win/latest.yml", "mac/latest-mac.yml"]:
                with self.subTest(stop=stop):
                    stage = Path(work) / "staging"
                    shutil.copytree(self.root, stage)
                    if stop.startswith("mac/"):
                        (stage / "win" / self.blockmap.name).unlink()
                    move = '  mv -f -- "$stage/$name" "$root/$name"'
                    fail = promote.replace(move, move + '\n  if [[ "$name" == "' + stop + '" ]]; then exit 23; fi')
                    self.assertNotEqual(fail, promote)
                    result = run_promotion(stage, fail)
                    self.assertEqual(result.returncode, 23, result.stderr)
                    self.assertIn(b"Previous feeds restored", result.stderr)
                    self.assertEqual(contents(), previous)
                    self.assertFalse(stage.exists())

            stage = Path(work) / "staging"
            shutil.copytree(self.root, stage)
            step = '        mv -f -- "$file" "$root/$platform/" ;;'
            signal = promote.replace(step, step.replace(' ;;', '\n        kill -TERM "$$" ;;'))
            self.assertNotEqual(signal, promote)
            stopped = run_promotion(stage, signal)
            self.assertEqual(stopped.returncode, 1, stopped.stderr)
            self.assertEqual(contents(), previous)
            self.assertFalse(stage.exists())

            shutil.copytree(self.root, stage)
            (stage / "win" / self.blockmap.name).unlink()
            no_map = run_promotion(stage, promote)
            self.assertEqual(no_map.returncode, 0, no_map.stderr)
            self.assertFalse((live / "win" / self.blockmap.name).exists())
            (live / "mac/Sozvon-3.9.4-arm64.zip").unlink()
            result = run_promotion(self.root, promote)
            self.assertEqual(result.returncode, 0, result.stderr)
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
