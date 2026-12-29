"""Download versioned Linux ARM64 executables without installing packages or running hooks."""
import base64
import hashlib
import subprocess
import tarfile
import tempfile
from pathlib import Path


def extract(package, integrity, binary):
    url = "https://registry.npmjs.org/" + package
    with tempfile.TemporaryFile() as stream:
        subprocess.run(["curl", "-q", "--fail", "--silent", "--show-error", "--proto", "=https",
                        "--max-time", "180", "--retry", "1", "--retry-all-errors", url], check=True, stdout=stream)
        stream.seek(0)
        assert hashlib.file_digest(stream, "sha512").digest() == base64.b64decode(integrity)
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:gz") as tar:
            item, = [entry for entry in tar if entry.isfile() and Path(entry.name).name == binary]
            data = tar.extractfile(item).read()
            assert data[:4] == b"\x7fELF" and data[18:20] == b"\xb7\x00"
            with Path(binary).open("xb") as output:
                output.write(data)


extract("@openai/codex/-/codex-0.179.0-linux-arm64.tgz",
        "lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg==", "codex")
extract("@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.353.tgz",
        "iMeS4NTdjNypoqMUR+m/trI72QFVaFtNxKO6WsOHksDU3K+YLNBc759A3dxiz5qfIAxsplElfzlqMQc+GU7qnQ==", "claude")
print("Verified Codex 0.179.0 and Claude Code 2.1.353 Linux ARM64")
