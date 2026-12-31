"""The guide's block that unpacks the second release, as printed. The pool then runs from what it unpacked."""
from pathlib import Path
import shutil
import subprocess

FOLDER = Path("/srv/pool")
BLOCK = r"""
RELEASE=/srv/pool/release-2
ARCHIVE=/srv/pool/release-2.tar.gz
RELEASE_SHA256="<approved checksum of the new archive>"
(
set -eu
umask 077
test "$(sha256sum < "$ARCHIVE" | cut -d ' ' -f 1)" = "$RELEASE_SHA256"
mkdir -m 700 "$RELEASE"
tar -xzf "$ARCHIVE" --no-same-owner -C "$RELEASE"
test "$(node --version)" = v26.15.0
)
[ $? -eq 0 ] && cd "$RELEASE" && echo "unpacked to $RELEASE"
"""


def said(digest):
    text = BLOCK.replace("<approved checksum of the new archive>", digest)
    return subprocess.run(["bash", "-c", text], capture_output=True, text=True, timeout=120, check=False).stdout.strip()


def exercise(archive, digest, beside):
    """beside: the same archive as the harness unpacked it."""
    release = FOLDER / "release-2"
    FOLDER.mkdir(mode=0o700, exist_ok=True)
    assert not release.exists()
    shutil.copyfile(archive, FOLDER / "release-2.tar.gz")
    assert said("0" * 64) == "" and not release.exists(), "guide: a wrong checksum did not stop the block"
    assert said(digest) == f"unpacked to {release}", "guide: the block did not unpack the release"
    assert subprocess.run(["diff", "-r", beside, release], capture_output=True, check=False).returncode == 0, \
        "guide: something else was unpacked"
    assert said(digest) == "", "guide: the block ran a second time over an unpacked release"
    print("GUIDE unpacked the second release: a wrong checksum and a second time refused, the pool runs from it")
    return release
