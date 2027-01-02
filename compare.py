"""Compare two Hex tags. A partial Linux report cannot approve an update."""
import argparse
import hashlib
import json
import os
import re
import sys
import tarfile
from urllib.request import urlopen

import bundle
from pick import REPO, by_tag, digest, version

# Paths in the desktop release. Watch whole subtrees where implementations split.
WATCH = {
    "src/paste.rs": "Paste dispatch and keystroke permission gate",
    "src/paste/": "Mac insertion, Chromium typing, clipboard capture and restoration",
    "src/keyboard.rs": "Posts keystrokes and types text",
    "src/dictation/modes/output.rs": "Chooses copy or paste and preserves failed output",
    "src/parakeet/output_history.rs": "Mac adapter for insertion and Paste Last",
    "src/dictation/clipboard_phrase.rs": "Reads clipboard text into a dictation",
    "src/desktop/onboarding.rs": "Requests microphone and checks accessibility",
    "src/desktop/permission_guide.rs": "Requests permission to post keys",
    "native/permission_guide.m": "Native permission prompts",
    "src/accessibility.rs": "Reads accessible text and selection",
    "src/accessibility/": "Uses macOS accessibility APIs",
    "src/suppression/": "Monitors physical keys and filters input events",
    "src/meeting/macos.rs": "Requests screen recording access",
    "src/calendar.swift": "Requests calendar access",
    "src/capture_host/permissions.rs": "Routes capture permission requests",
    "crates/capture/helper/Permissions.swift": "Native capture access checks",
    "src/desktop/login_item.rs": "Registers the app at login",
    "app/Info.plist": "Declares Mac usage descriptions",
    ".github/release/hex.entitlements": "Rights requested when signing",
    "src/main.rs": "Selects live.ndjson and opens the event log",
    "src/desktop/events.rs": "Serializes events and clears words before writing",
    "src/recognition.rs": "Emits cancellation and capture failures",
    "src/recognition/capture_actions.rs": "Emits capture starts",
    "src/recognition/output.rs": "Emits discards and transcription starts",
    "src/recognition/events.rs": "Emits paste and failure outcomes",
}
# Catch new locations using the APIs too, even outside the named subtrees.
MARKERS = (b"AXIsProcessTrusted", b"AXUIElement", b"CGRequest", b"CGPreflight",
           b"IOHIDRequestAccess", b"CGEventPost", b"CGEventTapCreate", b"NSPasteboard",
           b"requestAccess", b"SMAppService", b"live.ndjson", b"requestFullAccessToEvents")


def sources(stream):
    files = {}
    with tarfile.open(fileobj=stream, mode="r|gz") as archive:
        for member in archive:
            path = member.name.partition("/")[2]
            if not member.isfile():
                continue
            watched = path in WATCH or any(path.startswith(p) for p in WATCH if p.endswith("/"))
            if not watched and not (path.startswith(("src/", "crates/", "native/"))
                                    and path.endswith((".swift", ".rs", ".m", ".mm"))):
                continue
            data = archive.extractfile(member).read()
            if watched or any(marker in data for marker in MARKERS):
                files[path] = hashlib.sha256(data).hexdigest()
    return files


def source_changes(before, after):
    changes = []
    for path in sorted(before.keys() | after.keys()):
        if before.get(path) != after.get(path):
            why = "added" if path not in before else "missing" if path not in after else "modified"
            changes.append(f"source {why}: {path}")
    for path in WATCH:
        if path.endswith("/"):
            if not any(name.startswith(path) for name in after):
                changes.append(f"source missing directory: {path}")
        elif path not in before and path not in after:
            changes.append(f"source missing from both: {path}")
    return changes


HOST = re.compile(r"(?i)(?:https?|wss?)://(\[[0-9a-f:.]+\]|[a-z0-9.-]+(?:@[a-z0-9.-]+)?)([/:?#]?)")


def new_hosts(before, after):
    """Hosts only the new app names. Rust packs its strings without an end, so text can run on behind a host."""
    def hosts(rows):
        found = set()
        for name, url in rows:
            # One address can hide behind another: "https://a.example/xhttps://b.example".
            for match in HOST.finditer(url):
                found.add((name, match[1].lower().rstrip("."), bool(match[2])))
        return found

    known = {(name, host) for name, host, ended in hosts(before) if ended}
    loose = {(name, host) for name, host, ended in hosts(before) if not ended}
    new = set()
    for name, host, ended in hosts(after):
        if (name, host) in known | loose:
            continue
        # A word without a dot is the text behind a bare "https://", unless the address really ends there.
        if "." not in host and not host.startswith("[") and not (ended and host == "localhost"):
            continue
        # Run on: a known host with letters behind it, and no further dot that would make it another host.
        if not ended and any(name == n and host.startswith(h) and "." not in host[len(h):] for n, h in known):
            continue
        new.add((name, host))
    return sorted(new)


def bundle_changes(before, after):
    changes = []
    for key in sorted(before.keys() | after.keys()):
        a, b = before.get(key), after.get(key)
        if key == "addresses":
            changes += [f"address added: {name} {host}" for name, host in new_hosts(a, b)]
        elif isinstance(a, dict) and isinstance(b, dict):
            for path in sorted(a.keys() | b.keys()):
                if (path not in a or path not in b
                        or json.dumps(a[path], sort_keys=True, default=str)
                        != json.dumps(b[path], sort_keys=True, default=str)):
                    changes.append(f"{key} changed: {path}")
        elif a != b:
            changes.append(f"{key} changed")
    return changes


def snapshot(tag, pinned=None):
    sha = digest(by_tag(tag))
    if pinned and pinned != sha:
        raise ValueError("release digest changed after selection")
    url = f"https://codeload.github.com/{REPO}/tar.gz/refs/tags/v{version(tag)}"
    with urlopen(url, timeout=55) as stream:
        files = sources(stream)
    if not files:
        raise ValueError("empty source archive")
    return files, bundle.inspect_release(tag, sha)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=version)
    parser.add_argument("new", type=version)
    args = parser.parse_args()
    complete = sys.platform == "darwin"
    skipped = [] if complete else ["entitlements", "signature", "team", "notarization"]
    try:
        new = snapshot(args.new, os.getenv("SHA256"))
        old = new if args.new == args.old else snapshot(args.old)
        changes = source_changes(old[0], new[0]) + bundle_changes(old[1], new[1])
        if complete:
            for label, info in (("old", old[1]), ("new", new[1])):
                if not bundle.trusted(info):
                    changes.append(f"{label} app failed signature, team or notarization check")
        status = "changed" if changes else "same"
        if os.getenv("GITHUB_OUTPUT"):
            if not complete:
                raise RuntimeError("macOS required for a complete comparison")
            with open(os.environ["GITHUB_OUTPUT"], "a") as out:
                print(f"comparison={status}", file=out)
                print("changes=" + json.dumps([item[:300] for item in changes[:50]]), file=out)
        print(json.dumps(dict(comparison=status, changes=changes, complete=complete, skipped=skipped)))
    except Exception as error:
        print(json.dumps(dict(comparison="changed", complete=False, changes=[str(error)])))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
