"""Select a stable Hex release and pin its published Mac archive digest."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import re
from urllib.request import Request, urlopen

REPO = "anomalyco/hex"
API = f"https://api.github.com/repos/{REPO}/releases"
VERSION = re.compile(r"v?((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))")


def ask(url):
    """Ask GitHub's API. Runners share addresses, so without the job's own token its limit is soon used up."""
    token = os.environ.get("GITHUB_TOKEN")
    return urlopen(Request(url, headers={"Authorization": f"Bearer {token}"} if token else {}), timeout=45)


def version(value):
    match = VERSION.fullmatch(value)
    if not match:
        raise ValueError("expected a stable Hex version, e.g. v3.9.1")
    return match[1]


def number(value):
    return tuple(map(int, version(value).split(".")))


def stable(release):
    return (release["draft"] is False and release["prerelease"] is False
            and VERSION.fullmatch(release["tag_name"]) and release["published_at"])


def releases():
    page = 1
    while True:
        with ask(f"{API}?per_page=100&page={page}") as response:
            yield from json.load(response)
            if 'rel="next"' not in response.headers.get("Link", ""):
                return
        page += 1


def by_tag(tag):
    with ask(f"{API}/tags/v{version(tag)}") as response:
        release = json.load(response)
    if not stable(release) or version(release["tag_name"]) != version(tag):
        raise ValueError("not the requested stable release")
    return release


def asset_name(tag):
    return f"hex-{version(tag)}-macos-arm64.zip"


def digest(release):
    name = asset_name(release["tag_name"])
    matches = [a for a in release["assets"] if a["name"] == name]
    if len(matches) != 1:
        raise ValueError(f"expected exactly one {name}")
    value = matches[0].get("digest") or ""
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise ValueError(f"missing or invalid SHA-256 for {name}")
    return value.split(":")[1]


def choose(rows, current, now, *, security_repair=False, requested=None):
    floor = number(current)
    cutoff = now - timedelta(days=0 if security_repair else 3)
    candidates = []
    for row in rows:
        if not stable(row):
            continue
        tag = number(row["tag_name"])
        if requested:
            # Allow a manual replay of the baseline to exercise the workflow.
            if tag != number(requested) or tag < floor:
                continue
        elif tag <= floor:
            continue
        if datetime.fromisoformat(row["published_at"].replace("Z", "+00:00")) <= cutoff:
            candidates.append(row)
    if requested and not candidates:
        raise ValueError("requested release is ineligible or too young")
    return max(candidates, key=lambda r: number(r["tag_name"]), default=None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("current")
    parser.add_argument("--version", help="test this release explicitly")
    parser.add_argument("--security-repair", action="store_true", help="waive the 72-hour wait")
    args = parser.parse_args()
    rows = [by_tag(args.version)] if args.version else releases()
    row = choose(rows, args.current, datetime.now(timezone.utc),
                 security_repair=args.security_repair, requested=args.version)
    out = os.environ.get("GITHUB_OUTPUT")
    if row is None:
        if out:
            with open(out, "a") as stream:
                print("empty=true", file=stream)
        return
    selected = version(row["tag_name"])
    if out:
        with open(out, "a") as stream:
            print(f"version={selected}", file=stream)
            print(f"sha256={digest(row)}", file=stream)
    else:
        digest(row)  # A broken newest release must not silently select an older one.
    print(selected)


if __name__ == "__main__":
    main()
