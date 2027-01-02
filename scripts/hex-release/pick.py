"""Select a stable Hex release and pin its published Mac archive digest."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import re
from urllib.request import Request, urlopen

REPO = "anomalyco/hex"
API = f"https://api.github.com/repos/{REPO}/releases"
HERE = "https://api.github.com/repos/" + os.environ.get("GITHUB_REPOSITORY", "JustYannicc/iii-workers") + "/actions"
WORKFLOW = ".github/workflows/hex-release.yml"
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
    # The newest hundred are enough, and an hour without news costs one request.
    with ask(f"{API}?per_page=100") as response:
        return json.load(response)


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


def mark(outcome, tag, sha):
    """The name of the artifact that says what a run found. Anybody can look it up, and who made it."""
    return f"hex-{outcome}-{version(tag)}-{sha}"


def verdict(row):
    """What the newest finished run on main says about exactly this archive: cleared, waits, failed or None."""
    newest = None
    for outcome in ("cleared", "waits", "failed"):
        name = mark(outcome, row["tag_name"], digest(row))
        with ask(f"{HERE}/artifacts?name={name}&per_page=100") as response:
            found = json.load(response)
        # A fork's pull request can leave artifacts of any name. So many could hide a newer "failed".
        if found["total_count"] > 100:
            raise ValueError(f"too many artifacts called {name} to tell which one counts")
        for artifact in found["artifacts"]:
            # Only the name is believed, never what's inside.
            if artifact["name"] != name or artifact["expired"] or artifact["workflow_run"]["head_branch"] != "main":
                continue
            with ask(f"{HERE}/runs/{artifact['workflow_run']['id']}") as response:
                run = json.load(response)
            if ours(run, outcome) and (newest is None or artifact["created_at"] > newest[0]):
                newest = artifact["created_at"], outcome
    return newest and newest[1]


def ours(run, outcome):
    """A fork can have a main too, and any run can use our names, so the run itself has to be the right one."""
    return (run["head_repository"] is not None and run["head_repository"]["id"] == run["repository"]["id"]
            and run["path"] == WORKFLOW and run["head_branch"] == "main"
            and run["event"] in ("schedule", "workflow_dispatch")
            and run["conclusion"] is not None
            # Cut off or out of time is no success either, and takes an older "cleared" away.
            and (run["conclusion"] == "success") == (outcome != "failed"))


def compared_with(rows, accepted, chosen):
    """The newest older version that was cleared, so that changes add up to nothing unseen."""
    between = [r for r in rows if stable(r) and number(accepted) < number(r["tag_name"]) < number(chosen["tag_name"])]
    for row in sorted(between, key=lambda r: number(r["tag_name"]), reverse=True):
        try:
            digest(row)
        except ValueError:
            continue
        if verdict(row) == "cleared":
            return version(row["tag_name"])
    return version(accepted)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("accepted", help="the version all of this began with")
    parser.add_argument("--version", help="test this release, also once more")
    parser.add_argument("--looked-at", help="SHA-256 of the archive somebody has looked at by hand")
    parser.add_argument("--security-repair", action="store_true", help="waive the 72-hour wait")
    args = parser.parse_args()
    if args.looked_at and not (args.version and re.fullmatch("[0-9a-f]{64}", args.looked_at)):
        raise ValueError("a look by hand needs the version and the whole SHA-256")
    rows = releases()
    row = choose([by_tag(args.version)] if args.version else rows, args.accepted, datetime.now(timezone.utc),
                 security_repair=args.security_repair, requested=args.version)
    # A version is tested once by itself. Testing it again is for a person to start.
    if row is None or (not args.version and verdict(row)):
        return
    sha = digest(row)  # A broken newest release must not silently select an older one.
    if args.looked_at and args.looked_at != sha:
        raise ValueError("somebody looked at another archive")
    found = {"version": version(row["tag_name"]), "sha256": sha,
             "baseline": compared_with(rows, args.accepted, row)}
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as stream:
            for name, value in found.items():
                print(f"{name}={value}", file=stream)
    print(found["version"])


if __name__ == "__main__":
    main()
