"""Stage small, named runtime images for the private managed task."""

import json
import os
from pathlib import Path
import re
import stat
import struct

HERE = Path(__file__).resolve().parent
POOL_RUNTIME = HERE.parent

WORKERS = {"pools", "access", "watch", "ledger", "gateway"}
PROXY_INPUTS = (
    "restrict",
    "pool-proxy",
    "CLIProxyAPI-LICENSE",
    "DEPENDENCY-NOTICES.txt",
)
SURFACES = {
    "pools": (
        "POOL_NAME",
        "POOL_OWNER_FILE",
        "POOL_DATABASE_URL_FILE",
        "POOL_PROXY_KEY_FILE",
        "POOL_PROXY_SOCKET",
        "POOL_VAULT_SOCKET",
        "POOL_SOCKS_SOCKET",
        "POOL_DRAIN_MS",
        "POOL_AUDIT_HEALTH",
        "POOL_USAGE_HEALTH",
        "POOLS_SOCKET",
        "POOLS_PEER_UID",
        "POOLS_PEER_GID",
    ),
    "access": ("ACCESS_CONFIG_FILE", "POOL_NAME", "POOL_OWNER_FILE"),
    "watch": (
        "POOL_NAME",
        "POOL_OWNER_FILE",
        "POOL_DATABASE_URL_FILE",
        "POOL_WATCH_CONFIG_FILE",
        "POOL_WATCH_ALIAS_FILE",
        "POOL_WATCH_HEALTH",
        "deliveryFailed",
    ),
    "ledger": (
        "POOL_NAME",
        "POOL_OWNER_FILE",
        "POOL_DATABASE_URL_FILE",
        "LEDGER_MAINTENANCE",
        "LEDGER_PRICING",
        "LEDGER_ZONE",
    ),
    # Keep the stock Gateway bundle intact. The managed launcher does not start it.
    "gateway": (),
}

APP_DOCKERFILE = """# The caller supplies an immutable, Linux ARM64 GNU runtime image.
ARG RUNTIME
FROM ${RUNTIME}
USER root
WORKDIR /opt/pool/worker
COPY --chown=10001:10001 --chmod=0444 package.json ./package.json
COPY --chown=10001:10001 --chmod=0444 iii.worker.yaml ./iii.worker.yaml
COPY --chown=10001:10001 --chmod=0444 dist/index.js ./dist/index.js
@UI_COPY@RUN set -eu; \\
    test "$(uname -m)" = aarch64; \\
    test "$(node --version)" = v26.15.0; \\
    test -x /usr/bin/python3; \\
    /usr/bin/python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; \\
    test -s /etc/ssl/certs/ca-certificates.crt; \\
    node --check /opt/pool/worker/dist/index.js
RUN set -eu; \\
    for dir in /opt /opt/pool /opt/pool/worker /opt/pool/worker/dist /opt/pool/worker/ui /opt/pool/worker/ui/dist; do \\
        if [ -d "$dir" ]; then chown root:root "$dir"; chmod 0755 "$dir"; fi; \\
    done
@SOCKET_COPY@USER 10001:10001
ENTRYPOINT ["node", "/opt/pool/worker/dist/index.js"]
"""

PROXY_DOCKERFILE = """# The caller supplies an immutable, Linux ARM64 GNU runtime image.
ARG RUNTIME
FROM ${RUNTIME}
USER root
COPY --chmod=0555 pool-proxy /bin/pool-proxy
COPY --chmod=0555 restrict /bin/restrict
COPY --chmod=0444 CLIProxyAPI-LICENSE /licenses/CLIProxyAPI-LICENSE
COPY --chmod=0444 DEPENDENCY-NOTICES.txt /licenses/DEPENDENCY-NOTICES.txt
COPY --chmod=0555 run_socket.py /opt/pool/run_socket.py
COPY --chmod=0444 socket_access.py /opt/pool/socket_access.py
COPY --chmod=0555 supervise.py /opt/supervise.py
RUN set -eu; \\
    test "$(uname -m)" = aarch64; \\
    test "$(node --version)" = v26.15.0; \\
    test -x /usr/bin/python3; \\
    /usr/bin/python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; \\
    test -s /etc/ssl/certs/ca-certificates.crt; \\
    /usr/bin/python3 -IBS -m py_compile /opt/pool/run_socket.py /opt/pool/socket_access.py /opt/supervise.py; \\
    rm -rf /opt/pool/__pycache__ /opt/__pycache__; \\
    for dir in /opt /opt/pool /licenses; do chown root:root "$dir"; chmod 0755 "$dir"; done; \\
    mkdir -p /run/pool/in; chown root:root /run/pool; chmod 0755 /run/pool; \\
    chown 10008:10008 /run/pool/in; chmod 0700 /run/pool/in
USER 10008:10008
ENTRYPOINT ["/usr/bin/python3", "-IBS", "/opt/pool/run_socket.py", "proxy"]
"""


def require(condition):
    if not condition:
        raise ValueError("Invalid managed image input")


def directory(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and not path.is_symlink())
    require(path.resolve(strict=True) == path)
    return info


def read_regular(path, maximum):
    require(not path.is_symlink())
    fd = path.open("rb")
    try:
        info = os.fstat(fd.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        require(0 < info.st_size <= maximum)
        content = fd.read(maximum + 1)
        require(len(content) == info.st_size)
        return content
    finally:
        fd.close()


def copy_regular(source, target, maximum, mode=0o444):
    content = read_regular(source, maximum)
    target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    with target.open("xb") as output:
        output.write(content)
        output.flush()
        os.fchmod(output.fileno(), mode)


def write_text(path, contents):
    with path.open("x", encoding="utf-8") as output:
        output.write(contents)
        output.flush()
        os.fchmod(output.fileno(), 0o444)


def fresh_context(context):
    require(context.is_absolute())
    require(context.parent.is_dir() and context.parent.resolve(strict=True) == context.parent)
    require(not context.exists() and not context.is_symlink())
    context.mkdir(mode=0o755)


def build_directory(workers, name):
    require(name in WORKERS)
    require(workers.is_absolute() and directory(workers))
    package = workers / name
    directory(package)
    build = package / "build"
    directory(build)
    directory(build / "dist")
    return build


def validate_worker(build, name):
    package = json.loads(read_regular(build / "package.json", 256 * 1024))
    require(isinstance(package, dict))
    require(package.get("name") == name and package.get("type") == "module")
    require(isinstance(package.get("version"), str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", package["version"]))
    require(package.get("private") is True)
    manifest = read_regular(build / "iii.worker.yaml", 256 * 1024).decode("utf-8")
    require(re.search(r"(?m)^name:\s*" + re.escape(name) + r"\s*$", manifest) is not None)
    bundle = read_regular(build / "dist/index.js", 128 * 1024 * 1024)
    require(b"runMain" in bundle or name == "gateway")
    for surface in SURFACES[name]:
        require(surface.encode() in bundle)
    if name == "gateway":
        directory(build / "ui")
        directory(build / "ui/dist")
        page = read_regular(build / "ui/dist/page.js", 16 * 1024 * 1024)
        require(b'data-gateway-team":"tools"' in page and b"Weekly tool usage" in page)
        read_regular(build / "ui/dist/styles.css", 16 * 1024 * 1024)
    return bundle


def stage_worker(context: Path, workers: Path, name: str) -> Path:
    """Stage one packed worker build, including the ordinary Gateway UI."""
    build = build_directory(workers, name)
    bundle = validate_worker(build, name)
    fresh_context(context)
    copy_regular(build / "package.json", context / "package.json", 256 * 1024)
    copy_regular(build / "iii.worker.yaml", context / "iii.worker.yaml", 256 * 1024)
    copy_regular(build / "dist/index.js", context / "dist/index.js", 128 * 1024 * 1024)
    if name == "gateway":
        for leaf in ("page.js", "styles.css"):
            copy_regular(build / "ui/dist" / leaf, context / "ui/dist" / leaf, 16 * 1024 * 1024)
    socket_copy = ""
    if name == "pools":
        for source, leaf, maximum in (
            (HERE / "run_socket.py", "run_socket.py", 64 * 1024),
            (HERE / "socket_access.py", "socket_access.py", 64 * 1024),
            (POOL_RUNTIME / "supervise.py", "supervise.py", 128 * 1024),
        ):
            copy_regular(source, context / leaf, maximum, 0o555 if leaf != "socket_access.py" else 0o444)
        socket_copy = """COPY --chmod=0555 run_socket.py /opt/pool/run_socket.py
COPY --chmod=0444 socket_access.py /opt/pool/socket_access.py
COPY --chmod=0555 supervise.py /opt/supervise.py
"""
    ui_copy = ""
    if name == "gateway":
        ui_copy = "COPY --chown=10001:10001 --chmod=0444 ui/dist/page.js ./ui/dist/page.js\nCOPY --chown=10001:10001 --chmod=0444 ui/dist/styles.css ./ui/dist/styles.css\n"
    dockerfile = APP_DOCKERFILE.replace("@UI_COPY@", ui_copy).replace("@SOCKET_COPY@", socket_copy)
    write_text(context / "Dockerfile", dockerfile)
    # Keep a useful assertion close to the copy operation. The bundle bytes in
    # the image must match the bytes validated before staging.
    require(read_regular(context / "dist/index.js", 128 * 1024 * 1024) == bundle)
    return context


def is_arm64_elf(data):
    return (
        len(data) >= 64
        and data[:4] == b"\x7fELF"
        and data[4] == 2
        and data[5] == 1
        and struct.unpack_from("<H", data, 18)[0] == 183
        and struct.unpack_from("<H", data, 16)[0] in (2, 3)
    )


def validate_proxy_inputs(inputs):
    require(inputs.is_absolute())
    directory(inputs)
    require({path.name for path in inputs.iterdir()} == set(PROXY_INPUTS))
    for name in ("pool-proxy", "restrict"):
        data = read_regular(inputs / name, 128 * 1024 * 1024)
        require(is_arm64_elf(data))
        if name == "pool-proxy":
            require(b"POOL_PROXY_SNAPSHOT" in data)
    for name in ("CLIProxyAPI-LICENSE", "DEPENDENCY-NOTICES.txt"):
        read_regular(inputs / name, 2 * 1024 * 1024)


def stage_proxy(context: Path, inputs: Path) -> Path:
    """Stage the static ARM64 proxy tools and the managed socket entry."""
    validate_proxy_inputs(inputs)
    fresh_context(context)
    for name, maximum, mode in (
        ("pool-proxy", 128 * 1024 * 1024, 0o555),
        ("restrict", 128 * 1024 * 1024, 0o555),
        ("CLIProxyAPI-LICENSE", 2 * 1024 * 1024, 0o444),
        ("DEPENDENCY-NOTICES.txt", 2 * 1024 * 1024, 0o444),
        ("run_socket.py", 64 * 1024, 0o555),
        ("socket_access.py", 64 * 1024, 0o444),
    ):
        source = inputs / name if name in PROXY_INPUTS else HERE / name
        copy_regular(source, context / name, maximum, mode)
    copy_regular(POOL_RUNTIME / "supervise.py", context / "supervise.py", 128 * 1024, 0o555)
    write_text(context / "Dockerfile", PROXY_DOCKERFILE)
    return context
