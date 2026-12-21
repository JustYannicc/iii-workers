"""Synthetic inputs for the hosted managed release rehearsal."""

from __future__ import annotations

import base64
import hmac
import json
import os
import secrets
import subprocess
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = "proof-vault"


def _write(path: Path, data: bytes, mode: int, uid: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "wb") as output:
        output.write(data)
        output.flush()
        os.fchmod(output.fileno(), mode)
        if uid is not None:
            os.fchown(output.fileno(), uid, -1)


def build(work: Path) -> str:
    """Package the two synthetic workers together so the SDK sees its adjacent manifest."""
    backend = Path.cwd() / "workers" / BACKEND / "build"
    (backend / "dist").mkdir(parents=True)
    _write(backend / "package.json", json.dumps({
        "name": BACKEND, "version": "0.0.1", "private": True, "type": "module",
    }).encode(), 0o444)
    _write(backend / "iii.worker.yaml", f"name: {BACKEND}\nlanguage: javascript\n".encode(), 0o444)
    entry = backend / "dist/index.js"
    subprocess.run([
        "node_modules/.bin/esbuild", HERE / "standins.ts", "--bundle", "--platform=node",
        "--format=esm", "--target=node26", "--external:bufferutil", "--external:utf-8-validate",
        "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
        f"--outfile={entry}",
    ], check=True, capture_output=True)
    subprocess.run(["node", "--check", entry], check=True, capture_output=True)
    _write(work / "tailscale", (
        '#!/bin/sh\n'
        'if [ "$1" = "--help" ]; then echo "synthetic egress --config FILE"; exit 0; fi\n'
        f'exec node /opt/pool/project/workers/{BACKEND}/dist/index.js --egress "$@"\n'
    ).encode(), 0o555)
    return BACKEND


def prepare(host: Path, ca: Path) -> None:
    """Create synthetic task inputs and the persisted engine/vault directories."""
    inputs = host / "inputs"
    if not host.is_absolute() or not inputs.is_dir():
        raise ValueError("Expected the host harness and its private inputs directory")

    accounts = [
        {
            "provider": "codex",
            "account": account,
            "bucket": f"proof-{account}",
            "maxStreams": 2,
            "models": [{"model": "gpt-5", "aliases": [], "restriction": None}],
        }
        for account in ("a1", "a2")
    ]
    egress = {
        "route": "proof",
        "port": 19080,
        "exits": {"exit-a": ["192.0.2.9"]},
        "hosts": ["chatgpt.com"],
    }
    watch = {
        "delivery": None,
        "policy": {
            "annualLimit": None,
            "otherMonthlyUsd": 0,
            "prices": [],
            "weekStartsOn": 1,
            "zone": "UTC",
        },
    }
    for name, value in (
        ("accounts.json", accounts),
        ("egress.json", egress),
        ("watch.json", watch),
    ):
        _write(inputs / name, (json.dumps(value, separators=(",", ":")) + "\n").encode(), 0o600)
    _write(inputs / "routing.key", secrets.token_hex(32).encode(), 0o600)
    _write(inputs / "vault.key", secrets.token_hex(32).encode(), 0o600)

    engine = host / "engine"
    engine.mkdir(mode=0o700)
    engine.chmod(0o700)
    os.chown(engine, os.geteuid(), -1)
    for name in ("state", "vault", "config", "data"):
        child = engine / name
        child.mkdir(mode=0o700)
        os.chown(child, 10001, -1)
    state = engine / "state"
    vault_file = state / "proof-vault.json"
    subprocess.run(["node", HERE / "records.mjs", inputs / "vault.key", vault_file],
                   capture_output=True, check=True)
    values = json.loads(vault_file.read_bytes())
    os.chown(vault_file, 10001, -1)
    # Only this disposable runner trusts the test CA. Only the fixture
    # container sees the leaf key. Neither key is built into an image.
    ext = ca / "usage.ext"
    ext.write_text("subjectAltName=DNS:chatgpt.com\nextendedKeyUsage=serverAuth\n")
    subprocess.run(["openssl", "req", "-new", "-newkey", "ec", "-pkeyopt",
                    "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=UsageFixture",
                    "-keyout", state / "usage.key", "-out", ca / "usage.csr"],
                   capture_output=True, check=True)
    subprocess.run(["openssl", "x509", "-req", "-in", ca / "usage.csr", "-CA", ca / "ca.crt",
                    "-CAkey", ca / "ca.key", "-CAcreateserial", "-days", "1", "-extfile", ext,
                    "-out", state / "usage.crt"], capture_output=True, check=True)
    for path in (state / "usage.key", state / "usage.crt"):
        path.chmod(0o600)
        os.chown(path, 10001, -1)

    created_at = "2026-01-01T00:00:00Z"
    key = secrets.token_bytes(32)

    # Stock secrets 0.2.6 uses a truncated keyed fingerprint for both fields.
    def fingerprint(value):
        return hmac.new(key, value, "sha256").hexdigest()[:16]

    records = {}
    for account, reference in (("a1", "ref-a1"), ("a2", "ref-a2")):
        name = f"pool.{account}"
        records[name] = {
            "name": name,
            "description": None,
            "consumers": ["pools"],
            "created_at": created_at,
            "updated_at": created_at,
            "last_resolved_at": None,
            "last_resolved_by": None,
            "hint": "fixture",
            "fingerprint": fingerprint(values[reference].encode()),
            "nonce": "",
            "ciphertext": "",
            "backend": {"worker": BACKEND, "reference": reference},
        }
    vault = {
        "version": 2,
        "vault_id": str(uuid.uuid4()),
        "cipher": "xchacha20poly1305",
        "key_check": fingerprint(b"iii-secrets/key-check/v1"),
        "secrets": records,
    }
    _write(engine / "vault/vault.json", (json.dumps(vault) + "\n").encode(), 0o600, 10001)
    _write(
        engine / "secrets.key",
        (base64.b64encode(key) + b"\n"),
        0o600,
        10001,
    )
    _write(
        engine / "tailscale.yaml",
        b"proof: synthetic local-only route, no network access\n",
        0o600,
        10001,
    )


def reject_newline(host, image):
    # Replay the malformed input against the packaged Go executable. Only a
    # fixed diagnostic is public. No valid credentials or network are needed.
    path = host / "invalid.key"
    _write(path, secrets.token_hex(32).encode() + b"\n", 0o400, 10008)
    command = [
        "docker", "run", "--rm", "--pull", "never", "--read-only", "--network", "none",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--user", "10008:10008",
        "--mount", f"type=bind,source={path},target=/invalid.key,readonly",
        "-e", "POOL_VAULT_KEY_FILE=/invalid.key", "-e", "POOL_PROXY_KEY_FILE=/invalid.key",
        "-e", "POOL_PROXY_SOCKET=/proxy.sock",
        "-e", "POOL_VAULT_SOCKET=/vault.sock", "-e", "POOL_SOCKS_SOCKET=/socks.sock",
        "--entrypoint", "/bin/restrict", image, "/bin/pool-proxy",
    ]

    def expect_refusal(message):
        result = subprocess.run(command, capture_output=True, check=False, timeout=20)
        assert result.returncode == 1 and message in result.stderr

    expect_refusal(b"POOL_VAULT_KEY_FILE must hold 64 lowercase hex digits")
    # An unreadable file gives the same error. Remove only the newline and
    # require the next check to see the same readable key in both roles.
    os.truncate(path, 64)
    expect_refusal(b"POOL_VAULT_KEY_FILE and POOL_PROXY_KEY_FILE must differ")
    print("Packaged proxy refused a trailing newline and read the same file without it")
