"""Inspect the release zip without running it. Only Apple can verify the signature."""
import hashlib
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen
import zipfile

from pick import REPO, asset_name, version

TEAM = "5NZ4Q7NXJ4"  # Hex app/update-requirement.txt
MAIN = "Contents/MacOS/hex"
MACHO = {bytes.fromhex(m) for m in (
    "feedface", "feedfacf", "cafebabe", "cafebabf", "cefaedfe", "cffaedfe", "bebafeca", "bfbafeca"
)}
BACKGROUND = {"LoginItems", "LaunchAgents", "LaunchDaemons", "PrivilegedHelperTools",
              "StartupItems", "BackgroundItems", "XPCServices"}
URL = re.compile(rb"""(?:https?|wss?)://[a-zA-Z0-9\[\]][^\s\x00-\x1f\x7f-\xff"'<>\\]{0,2047}""", re.I)


def download(tag, expected, folder):
    name = asset_name(tag)
    path = folder / name
    sha = hashlib.sha256()
    url = f"https://github.com/{REPO}/releases/download/v{version(tag)}/{name}"
    with urlopen(url, timeout=55) as response, path.open("xb") as out:
        while block := response.read(1024 * 1024):
            sha.update(block)
            out.write(block)
    if sha.hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {name}")
    return path


def inspect_zip(path, tag):
    programs, addresses, background, privacy = {}, set(), {}, {}
    with zipfile.ZipFile(path) as archive:
        for entry in archive.infolist():
            name = entry.filename
            if entry.is_dir() or name.startswith("__MACOSX/"):
                continue
            if not name.startswith("Hex.app/") or ".." in Path(name).parts:
                raise ValueError("unexpected archive layout")
            relative = name[len("Hex.app/"):]
            with archive.open(entry) as stream:
                head = stream.read(4)
                native = head in MACHO
                if native or head.startswith(b"#!") or (entry.external_attr >> 16) & 0o111:
                    programs[relative] = "Mach-O" if native else "executable"
                    tail = head
                    while block := stream.read(1024 * 1024):
                        chunk = tail + block
                        # Keep incomplete matches across block boundaries.
                        for match in URL.finditer(chunk):
                            if match.end() < len(chunk):
                                addresses.add((relative, match[0].decode("ascii")))
                        tail = chunk[-2060:]
                    addresses.update((relative, m.decode("ascii")) for m in URL.findall(tail))
            if BACKGROUND.intersection(Path(relative).parts):
                background[relative] = hashlib.sha256(archive.read(entry)).hexdigest()
            if relative.endswith(".plist"):
                data = plistlib.loads(archive.read(entry))
                if relative == "Contents/Info.plist":
                    if (data["CFBundleIdentifier"] != "anomaly.hex"
                            or data["CFBundleShortVersionString"] != version(tag)
                            or data["CFBundleExecutable"] != "hex"):
                        raise ValueError("unexpected bundle identity or version")
                for key, value in data.items():
                    if key.startswith(("SM", "LSBackground", "LSUIElement", "BGTask")):
                        background[f"{relative}/{key}"] = value
                    if "UsageDescription" in key:
                        privacy[f"{relative}/{key}"] = value
        archive.getinfo("Hex.app/Contents/Info.plist")
    if programs.get(MAIN) != "Mach-O":
        raise ValueError("missing main executable")
    return {"programs": programs, "addresses": sorted(addresses),
            "background": background, "privacy": privacy}


def apple(app, programs):
    def run(*args):
        return subprocess.run(args, capture_output=True, timeout=90)

    signature = run("codesign", "--verify", "--deep", "--strict", app)
    gate = run("spctl", "--assess", "--type", "execute", "--verbose=4", app)
    ticket = run("xcrun", "stapler", "validate", app)
    teams, rights = {}, {}
    for name, kind in programs.items():
        if kind != "Mach-O":
            continue
        details = run("codesign", "-d", "--verbose=4", app / name)
        team = re.search(rb"^TeamIdentifier=(.+)$", details.stderr, re.M)
        teams[name] = team[1].decode() if team and not details.returncode else None
        ent = run("codesign", "-d", "--entitlements", "-", "--xml", app / name)
        ent.check_returncode()
        xml = ent.stdout.strip(b"\0 \n")
        rights[name] = plistlib.loads(xml) if xml else {}
    return {"teams": teams, "entitlements": rights, "signed": signature.returncode == 0,
            "notarized": gate.returncode == ticket.returncode == 0
            and b"source=Notarized Developer ID" in gate.stderr + gate.stdout}


def trusted(info):
    return (info["signed"] and info["notarized"] and info["teams"].get(MAIN) == TEAM
            and all(team == TEAM for team in info["teams"].values()))


def inspect_release(tag, sha, install=False):
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        archive = download(tag, sha, folder)
        info = inspect_zip(archive, tag)
        if sys.platform == "darwin":
            subprocess.run(["ditto", "-x", "-k", archive, folder], check=True)
            app = folder / "Hex.app"
            info.update(apple(app, info["programs"]))
        if install:
            if sys.platform != "darwin" or not trusted(info):
                raise ValueError("signature, team or notarization check failed")
            dest = Path("/Applications/Hex.app")
            if dest.exists():
                raise FileExistsError(dest)
            shutil.move(app, dest)
        return info


if __name__ == "__main__":
    inspect_release(os.environ["VERSION"], os.environ["SHA256"], install=True)
    print("Verified and installed Hex", os.environ["VERSION"])
