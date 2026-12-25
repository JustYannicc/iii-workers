"""Stage the pinned stock console as an image context of its own, outside the seven pool images."""
import hashlib
import io
import json
from pathlib import Path
import shutil
import sys
import tarfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from offline_stock import read_input

RELEASE = json.loads((HERE / "console-release.json").read_text())
PIN = RELEASE["platforms"]["linux-arm64"]
URL = f"https://api.workers.iii.dev/download/ade/{RELEASE['version']}/{PIN['target']}"
LARGEST_ARCHIVE = 32 * 1024 * 1024
LARGEST_BINARY = 96 * 1024 * 1024


def binary(archive):
    if hashlib.sha256(archive).hexdigest() != PIN["sha256"]:
        raise ValueError("Wrong console archive")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        member = tar.next()
        if (member is None or member.name != "ade" or not member.isfile() or member.issparse()
                or not 0 < member.size <= LARGEST_BINARY):
            raise ValueError("Unexpected console package")
        data = tar.extractfile(member).read(member.size + 1)
        if tar.next() is not None or hashlib.sha256(data).hexdigest() != PIN["binarySha256"]:
            raise ValueError("Expected the single pinned console binary")
    return data


def stage_console(context, archive):
    data = binary(read_input(archive, LARGEST_ARCHIVE))
    context.mkdir()
    (context / "ade").write_bytes(data)
    for name in ("Dockerfile", "config.yaml", "console_start.py", "workspace.json"):
        shutil.copyfile(HERE / "console" / name, context / name)
