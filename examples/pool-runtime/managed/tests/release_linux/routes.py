"""Run a test client in the Gateway image against the managed socket in Compose."""

import hashlib
import json
import secrets
import shutil
import socket
import ssl
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import urlopen

from database import docker_ip

HERE = Path(__file__).resolve().parent


def _run(args, **kwargs):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **kwargs).stdout.decode().strip()


def _gateway(project: str) -> str:
    found = _run(["docker", "ps", "-q", "--filter", f"label=com.docker.compose.project={project}",
                  "--filter", "label=com.docker.compose.service=engine", "--no-trunc"])
    ids = found.splitlines()
    if len(ids) != 1:
        raise RuntimeError("managed engine container is not unique")
    return ids[0]


def _prepare_tls(host: Path, ca: Path, gateway: str) -> tuple[Path, Path, int]:
    cert = ca / "ca.crt"
    key = ca / "ca.key"
    if not cert.is_file() or not key.is_file():
        raise ValueError("synthetic issuer CA files are missing")
    with socket.socket() as sock:
        sock.bind((gateway, 0))
        port = sock.getsockname()[1]
    host.mkdir(parents=True, exist_ok=True, mode=0o700)
    tls_key, csr, server_cert = host / "issuer.key", host / "issuer.csr", host / "issuer.crt"
    extensions = host / "issuer.ext"
    extensions.write_text(f"subjectAltName=IP:{gateway},IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n")
    extensions.chmod(0o600)
    try:
        subprocess.run(["openssl", "req", "-new", "-nodes", "-newkey", "ec", "-pkeyopt",
                        "ec_paramgen_curve:prime256v1", "-subj", "/CN=managed-proof-issuer",
                        "-keyout", str(tls_key), "-out", str(csr)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["openssl", "x509", "-req", "-in", str(csr), "-CA", str(cert), "-CAkey", str(key),
                        "-CAcreateserial", "-days", "1", "-sha256", "-extfile", str(extensions),
                        "-out", str(server_cert)], check=True, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
    except subprocess.CalledProcessError as error:
        raise RuntimeError("could not issue synthetic issuer certificate") from error
    finally:
        csr.unlink(missing_ok=True)
        extensions.unlink(missing_ok=True)
    tls_key.chmod(0o600)
    server_cert.chmod(0o644)
    return tls_key, server_cert, port


@contextmanager
def issuer(host: Path, ca: Path, access_dsn: str):
    """Write Access's synthetic trust policy, start a local OIDC issuer and yield route checks."""
    host, ca = Path(host), Path(ca)
    probe_dir = host / "route-probe"
    probe_dir.mkdir(mode=0o755, parents=True, exist_ok=True)
    probe_dir.chmod(0o755)
    gateway = docker_ip()
    tls_key, server_cert, port = _prepare_tls(host, ca, gateway)
    origin = f"https://{gateway}:{port}"
    scim = secrets.token_urlsafe(32)
    policy = {
        "issuer": origin,
        "clientId": "managed-release-proof",
        "deviceEndpoint": origin + "/device",
        "authorizationEndpoint": origin + "/authorize",
        "tokenEndpoint": origin + "/token",
        "jwksUri": origin + "/keys",
        "verificationOrigin": origin,
        "acr": "mfa",
        "teams": [{"group": "pool-team-proof", "team": "proof"}],
        "admins": ["pool-admins"],
        "toolsOnly": [],
        "entitlements": [],
        "maxConcurrent": 3,
        "staticPerMinute": 60,
    }
    access = host / "inputs" / "access.json"
    access.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    access.write_text(json.dumps({"databaseUrl": access_dsn, "scimDigest": hashlib.sha256(scim.encode()).hexdigest(),
                                  "policy": policy}, separators=(",", ":")))
    access.chmod(0o600)
    (probe_dir / "ca.crt").write_bytes((ca / "ca.crt").read_bytes())
    (probe_dir / "ca.crt").chmod(0o444)
    shutil.copyfile(HERE / "client.mjs", probe_dir / "client.mjs")
    (probe_dir / "client.mjs").chmod(0o444)
    config = host / "issuer-config.json"
    config.write_text(json.dumps({"origin": origin, "bind": gateway, "port": port, "clientId": policy["clientId"],
                                  "acr": policy["acr"], "key": str(tls_key),
                                  "tlsKey": str(tls_key), "cert": str(server_cert)}, separators=(",", ":")))
    config.chmod(0o600)
    script = HERE / "issuer.mjs"
    process = subprocess.Popen(["node", str(script), str(config)], stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    try:
        context = ssl.create_default_context(cafile=str(ca / "ca.crt"))
        deadline = time.monotonic() + 10
        while True:
            if process.poll() is not None:
                raise RuntimeError("synthetic issuer failed to start")
            try:
                with urlopen(origin + "/healthz", context=context, timeout=1) as response:
                    if response.status == 200:
                        break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("synthetic issuer did not become ready") from None
                time.sleep(0.1)
        yield lambda project, images, **opts: _check(probe_dir, project, images, scim, **opts)
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=2)


def _check(probe_dir: Path, project: str, images: dict[str, str], scim: str, *, directory_only=False, seeded=False) -> None:
    engine = _gateway(project)
    image = images.get("gateway")
    if not isinstance(image, str) or "@sha256:" not in image:
        raise ValueError("Gateway image must be pinned by digest")
    config = probe_dir / "input.json"
    config.write_text(json.dumps({"scim": scim, "directoryOnly": directory_only, "seeded": seeded}, separators=(",", ":")))
    config.chmod(0o444)
    result = _run(["docker", "run", "--rm", "--pull", "never", "--read-only", "--cap-drop", "ALL", "--security-opt",
          "no-new-privileges:true", "--network", f"container:{engine}", "--user", "10003:10004",
          "--mount", f"type=volume,source={project}_managed-socket,target=/run/managed,readonly",
          "--mount", f"type=bind,source={probe_dir},target=/proof,readonly", "--env",
          "NODE_EXTRA_CA_CERTS=/proof/ca.crt", "--entrypoint", "node", image,
          "/proof/client.mjs", "/proof/input.json"])
    expected = "Directory ready" if directory_only else "MANAGED_ROUTE_PROOF_PASS identity administrator socket"
    if result != expected:
        raise RuntimeError("managed route client did not return its fixed success marker")
