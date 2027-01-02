from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import tarfile
import unittest
from unittest.mock import patch
import zipfile

import bundle
import compare
import events
import pick
import result

NOW = datetime(2026, 7, 10, tzinfo=timezone.utc)
SHA = "a" * 64


def release(tag, hours=96, **extra):
    return dict(tag_name="v" + tag, draft=False, prerelease=False,
                published_at=(NOW - timedelta(hours=hours)).isoformat(),
                assets=[{"name": pick.asset_name(tag), "digest": "sha256:" + SHA}]) | extra


class Selection(unittest.TestCase):
    def test_latest_mature_numeric_version(self):
        rows = [release("3.9.9"), release("3.11.0", 71), release("3.10.0", 72),
                release("3.12.0", prerelease=True), release("4.0.0", draft=True)]
        self.assertEqual(pick.choose(rows, "v3.9.1", NOW), rows[2])
        self.assertEqual(pick.choose(rows, "3.9.1", NOW, security_repair=True), rows[1])

    def test_no_candidate(self):
        rows = [release("3.9.0"), release("3.9.1"), release("3.9.2", 71),
                release("4.0.0", tag_name="v4.0.0-beta.2")]
        self.assertIsNone(pick.choose(rows, "3.9.1", NOW))

    def test_manual_does_not_bypass_policy(self):
        for row in [release("3.9.2", 6), release("3.9.0"), release("3.9.3", prerelease=True)]:
            with self.assertRaises(ValueError):
                pick.choose([row], "3.9.1", NOW, requested=row["tag_name"])
        row = release("3.9.2", 6)
        self.assertIs(pick.choose([row], "3.9.1", NOW, requested="3.9.2", security_repair=True), row)

    def test_missing_archive_or_sha(self):
        row = release("3.9.2")
        self.assertEqual(pick.digest(row), SHA)
        for assets in ([], [{"name": "other.zip"}], [{"name": pick.asset_name("3.9.2")}],
                       row["assets"] * 2):
            with self.assertRaises(ValueError):
                pick.digest(dict(row, assets=assets))

    def test_picker_stdout(self):
        for rows, expected in [([], ""), ([release("3.9.2")], "3.9.2")]:
            stdout = io.StringIO()
            with patch.dict(os.environ, {"GITHUB_OUTPUT": ""}), redirect_stdout(stdout), \
                    patch("sys.argv", ["pick.py", "3.9.1"]), patch("pick.releases", return_value=rows), \
                    patch("pick.verdict", return_value=None), \
                    patch("pick.datetime", wraps=datetime) as clock:
                clock.now.return_value = NOW
                pick.main()
            self.assertEqual(stdout.getvalue().strip(), expected)

    def test_wrong_download(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch("bundle.urlopen", return_value=io.BytesIO(b"wrong")), self.assertRaises(ValueError):
                bundle.download("3.9.2", SHA, Path(directory))


def snapshot(names):
    data = io.BytesIO()
    with tarfile.open(mode="w:gz", fileobj=data) as archive:
        for name in names:
            item = tarfile.TarInfo("hex-test/" + name)
            item.size = 2
            archive.addfile(item, io.BytesIO(b"ok"))
    data.seek(0)
    return compare.sources(data)


def app(extra=None):
    archive = io.BytesIO()
    metadata = {"CFBundleIdentifier": "anomaly.hex", "CFBundleShortVersionString": "3.9.1",
                "CFBundleExecutable": "hex"}
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("Hex.app/Contents/Info.plist", plistlib.dumps(metadata))
        z.writestr("Hex.app/" + bundle.MAIN, b"\xcf\xfa\xed\xfehttps://example.org/v1\0")
        for name, content in (extra or {}).items():
            z.writestr("Hex.app/Contents/" + name, content)
    archive.seek(0)
    return bundle.inspect_zip(archive, "3.9.1")


class Comparison(unittest.TestCase):
    def test_missing_and_renamed_source(self):
        names = {path + "one.rs" if path.endswith("/") else path for path in compare.WATCH}
        before = snapshot(names)
        self.assertEqual(compare.source_changes(before, before), [])
        after = snapshot(names - {"src/keyboard.rs"} | {"src/renamed.rs"})
        self.assertIn("source missing: src/keyboard.rs", compare.source_changes(before, after))
        self.assertTrue(compare.source_changes(after, after))

    def test_new_helper_address_and_agent(self):
        old = app()
        self.assertEqual(compare.bundle_changes(old, app()), [])
        new = app({"MacOS/helper": b"#!/bin/sh\nhttps://example.net/api",
                   "Library/LaunchAgents/job.plist": plistlib.dumps({"Label": "other"})})
        changes = "\n".join(compare.bundle_changes(old, new))
        for part in ("programs", "MacOS/helper example.net", "background"):
            self.assertIn(part, changes)

    def test_only_new_hosts_count(self):
        web = "https" + "://"

        def hosts(*rests):
            return [host for _, host in compare.new_hosts(
                [("hex", web + "opencode.ai/v1"), ("hex", web + "example.org/v1one")],
                [("hex", rest if "://" in rest[:8] else web + rest) for rest in rests])]

        # The same hosts, with other text behind them, and a bare scheme with words behind it.
        self.assertEqual(hosts("opencode.ai/v2/installcould", "opencode.aiYour", "example.org/v1two",
                               "an", "wss" + "://ws" + "://Hex"), [])
        # Other hosts, also those that only begin like a known one, and one behind another address.
        self.assertEqual(hosts("opencode.ai.evil.example/v1"), ["opencode.ai.evil.example"])
        self.assertEqual(hosts("opencode.airy.example"), ["opencode.airy.example"])
        self.assertEqual(hosts("opencode.aix/v1"), ["opencode.aix"])
        self.assertEqual(hosts("example.org/tag" + web + "evil.example/x"), ["evil.example"])
        signed_in = "@".join(("opencode.ai", "evil.example"))
        self.assertEqual(hosts(signed_in + "/x"), [signed_in])
        self.assertEqual(hosts("ws://127.0.0.1:9", "http://localhost:80"), ["127.0.0.1", "localhost"])
        # In another program of the app a known host is new, too.
        known = web + "example.org/"
        self.assertEqual(compare.new_hosts([("hex", known)], [("helper", known)]), [("helper", "example.org")])

    def test_partial_report_and_failed_download(self):
        files = {path + "file" if path.endswith("/") else path: SHA for path in compare.WATCH}
        with patch("sys.argv", ["compare.py", "v3.9.1", "v3.9.2"]), \
                patch.dict(os.environ, {"GITHUB_OUTPUT": ""}), patch("sys.platform", "linux"), \
                patch("compare.snapshot", return_value=(files, app())) as read:
            stdout = io.StringIO()
            with redirect_stdout(stdout):
                self.assertEqual(compare.main(), 0)
            response = json.loads(stdout.getvalue())
            self.assertFalse(response["complete"])
            self.assertEqual(response["comparison"], "same")
            read.side_effect = ValueError("missing archive")
            stdout = io.StringIO()
            with redirect_stdout(stdout):
                self.assertEqual(compare.main(), 1)
            self.assertEqual(json.loads(stdout.getvalue())["comparison"], "changed")

    def test_rights_team_and_notarization(self):
        old = dict(teams={bundle.MAIN: bundle.TEAM}, entitlements={bundle.MAIN: {}},
                   signed=True, notarized=True)
        self.assertTrue(bundle.trusted(old))
        new = dict(old, entitlements={bundle.MAIN: {"camera": True}})
        self.assertTrue(compare.bundle_changes(old, new))
        for new in (dict(old, teams={bundle.MAIN: "OTHER"}), dict(old, notarized=False),
                    dict(old, signed=False)):
            self.assertTrue(compare.bundle_changes(old, new))
            self.assertFalse(bundle.trusted(new))

    def test_reads_rights_as_xml(self):
        def run(args, **_):
            plist = plistlib.dumps({"com.apple.security.device.audio-input": True})
            # Without --xml newer Macs print a list for people, which is no property list.
            out = (plist + b"\0" if "--xml" in args else b"[Dict]\n") if "--entitlements" in args else b""
            err = b"TeamIdentifier=" + bundle.TEAM.encode() + b"\nsource=Notarized Developer ID\n"
            return subprocess.CompletedProcess(args, 0, out, err)

        with patch("bundle.subprocess.run", run):
            info = bundle.apple(Path("Hex.app"), {bundle.MAIN: "Mach-O", "Contents/x.sh": "executable"})
        self.assertEqual(info["entitlements"], {bundle.MAIN: {"com.apple.security.device.audio-input": True}})
        self.assertTrue(bundle.trusted(info))

    def test_token_goes_to_the_api_alone(self):
        asked = []
        with patch.dict(os.environ, {"GITHUB_TOKEN": "made-up"}), \
                patch("pick.urlopen", lambda request, timeout: asked.append(request) or io.BytesIO(
                    json.dumps(release("3.9.1")).encode())), \
                patch("bundle.urlopen", lambda url, timeout: asked.append(url) or io.BytesIO(b"x")), \
                tempfile.TemporaryDirectory() as directory:
            pick.by_tag("3.9.1")
            with self.assertRaises(ValueError):
                bundle.download("3.9.1", SHA, Path(directory))
        self.assertEqual(asked[0].host, "api.github.com")
        self.assertEqual(asked[0].get_header("Authorization"), "Bearer made-up")
        self.assertIsInstance(asked[1], str)   # the download itself carries nothing


class Contracts(unittest.TestCase):
    def test_no_words_even_on_failure(self):
        event = dict(kind="dictation", phase={"failed": "no target"}, timestamp_ms=1, text="")
        self.assertEqual(events.parse(json.dumps(event), {"basket"}), ["failed"])
        for extra in (dict(phase="failed"), dict(text="other"), dict(reason="a basket"),
                      dict(phase={"failed": "basket"}), dict(phase="unknown")):
            with self.assertRaises(ValueError):
                events.parse(json.dumps(event | extra), {"basket"})

    def test_incomplete_or_changed_never_approved(self):
        jobs = {name: dict(result="success", outputs={})
                for name in ("select", "install", "window", "failure", "events", "cli", "compare")}
        jobs["events"]["outputs"] = dict(copy_phase="pasted")
        jobs["select"]["outputs"] = dict(version="3.9.2", sha256=SHA)
        jobs["compare"]["outputs"] = dict(comparison="same")
        outcome = lambda looked_at="": result.report(jobs, looked_at)["outcome"]
        self.assertEqual(outcome(), "cleared")
        jobs["window"]["result"] = "skipped"
        self.assertEqual(outcome(), "failed")
        self.assertEqual(outcome(SHA), "failed")   # a look by hand doesn't make red green
        jobs["window"]["result"] = "success"
        jobs["compare"]["outputs"]["comparison"] = "changed"
        self.assertEqual(outcome(), "waits")
        self.assertEqual(outcome("b" * 64), "waits")
        self.assertEqual(outcome(SHA), "cleared")
        jobs["compare"]["outputs"]["comparison"] = ""
        self.assertEqual(outcome(SHA), "failed")
        jobs["select"]["outputs"] = {}
        self.assertEqual(outcome(""), "failed")


class Runs(unittest.TestCase):
    """What earlier runs say, answered by a made-up GitHub."""

    def github(self, *made):
        """`made`: name of the artifact, and what differs from a good scheduled run on main."""
        artifacts, runs = {}, {}
        for number, (name, *other) in enumerate(made, 1):
            run = dict(path=pick.WORKFLOW, head_branch="main", event="schedule", name="Check a Hex release",
                       conclusion="failure" if "failed" in name else "success",
                       repository={"id": 7}, head_repository={"id": 7})
            run |= other[0] if other else {}
            runs[number] = run
            artifacts.setdefault(name, []).append(dict(
                name=name, expired=run.pop("expired", False), created_at=f"2026-07-{number:02}T00:00:00Z",
                workflow_run=dict(id=number, head_branch=run["head_branch"])))

        def ask(url):
            self.asked.append(url)
            if "/artifacts?name=" in url:
                name = url.split("name=")[1].split("&")[0]
                return io.BytesIO(json.dumps({"total_count": self.total or len(artifacts.get(name, [])),
                                              "artifacts": artifacts.get(name, [])}).encode())
            return io.BytesIO(json.dumps(runs[int(url.rsplit("/", 1)[1])]).encode())

        self.asked, self.total = [], None
        return patch("pick.ask", ask)

    def test_only_our_own_runs_on_main_count(self):
        name = pick.mark("cleared", "3.9.2", SHA)
        self.assertEqual(name, f"hex-cleared-3.9.2-{SHA}")
        for good in ({}, dict(event="workflow_dispatch"), dict(name="another title")):
            with self.subTest(good), self.github((name, good)):
                self.assertEqual(pick.verdict(release("3.9.2")), "cleared")
        for bad in (dict(head_repository={"id": 8}), dict(head_repository=None),
                    dict(head_repository={"id": 8}, event="pull_request"),
                    dict(head_branch="proof/x"), dict(path=".github/workflows/ci.yml"), dict(event="push"),
                    dict(event="pull_request"), dict(conclusion="failure"), dict(conclusion="cancelled"),
                    dict(conclusion=None), dict(expired=True)):
            with self.subTest(bad), self.github((name, bad)):
                self.assertIsNone(pick.verdict(release("3.9.2")))

    def test_the_newest_finished_run_counts(self):
        made = {outcome: pick.mark(outcome, "3.9.2", SHA) for outcome in ("cleared", "waits", "failed")}
        for *older, last in (("cleared", "failed"), ("cleared", "waits"), ("failed", "cleared"),
                             ("waits", "cleared"), ("cleared", "waits", "failed"), ("failed",)):
            with self.subTest((older, last)), self.github(*((made[o],) for o in (*older, last))):
                self.assertEqual(pick.verdict(release("3.9.2")), last)
                self.assertIsNone(pick.verdict(release("3.9.3")))
        for conclusion in ("failure", "cancelled", "timed_out"):
            with self.subTest(conclusion), self.github((made["cleared"],), (made["failed"], dict(conclusion=conclusion))):
                self.assertEqual(pick.verdict(release("3.9.2")), "failed")
        # More than one page could hide a newer answer: then there is none.
        with self.github((made["cleared"],)):
            self.total = 101
            with self.assertRaises(ValueError):
                pick.verdict(release("3.9.2"))
            self.total = 100
            self.assertEqual(pick.verdict(release("3.9.2")), "cleared")
        # One that isn't ours or isn't finished doesn't take the place of one that is.
        with self.github((made["cleared"],), (made["failed"], dict(head_repository={"id": 8})),
                         (made["waits"], dict(conclusion=None))):
            self.assertEqual(pick.verdict(release("3.9.2")), "cleared")
        # The same version with another archive is another one.
        with self.github((pick.mark("cleared", "3.9.2", "b" * 64),)):
            self.assertIsNone(pick.verdict(release("3.9.2")))

    def test_compared_with_the_last_one_cleared(self):
        rows = [release(tag) for tag in ("3.9.4", "3.9.3", "3.9.2", "3.9.1", "3.9.0")]
        with self.github((pick.mark("cleared", "3.9.2", SHA),), (pick.mark("cleared", "3.9.3", SHA),),
                         (pick.mark("waits", "3.9.3", SHA),)):
            self.assertEqual(pick.compared_with(rows, "3.9.1", rows[0]), "3.9.2")
        with self.github():
            self.assertEqual(pick.compared_with(rows, "3.9.1", rows[0]), "3.9.1")
            self.asked.clear()
            self.assertEqual(pick.compared_with(rows, "3.9.1", rows[3]), "3.9.1")
            self.assertEqual(self.asked, [])

    def test_what_the_jobs_are_told(self):
        def picked(*arguments, made=(), rows=(release("3.9.2"), release("3.9.1"))):
            with tempfile.TemporaryDirectory() as folder, self.github(*made), \
                    patch("pick.releases", return_value=list(rows)), \
                    patch("pick.by_tag", lambda tag: release(pick.version(tag))), \
                    patch("pick.datetime", wraps=datetime) as clock, \
                    patch("sys.argv", ["pick.py", "3.9.1", *arguments]), \
                    patch.dict(os.environ, {"GITHUB_OUTPUT": os.path.join(folder, "out")}), \
                    redirect_stdout(io.StringIO()):
                clock.now.return_value = NOW
                Path(folder, "out").touch()
                pick.main()
                return dict(line.split("=") for line in Path(folder, "out").read_text().split())

        new = dict(version="3.9.2", sha256=SHA, baseline="3.9.1")
        self.assertEqual(picked(), new)
        # An hour without news costs nothing but the list of releases.
        self.assertEqual(picked(rows=[release("3.9.1")]), {})
        self.assertEqual(self.asked, [])
        waits = [(pick.mark("waits", "3.9.2", SHA),)]
        self.assertEqual(picked(made=waits), {})
        self.assertEqual(picked("--version", "3.9.2", "--looked-at", SHA, made=waits), new)
        self.assertEqual(picked("--version", "3.9.1"), dict(new, version="3.9.1"))
        for wrong in (["--looked-at", SHA], ["--version", "3.9.2", "--looked-at", "b" * 64],
                      ["--version", "3.9.2", "--looked-at", SHA[:12]], ["--version", "3.9.2; id"]):
            with self.subTest(wrong), self.assertRaises(ValueError):
                picked(*wrong)


if __name__ == "__main__":
    unittest.main()
