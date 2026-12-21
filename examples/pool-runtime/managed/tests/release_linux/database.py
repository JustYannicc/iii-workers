"""Disposable PostgreSQL fixture for the hosted managed release rehearsal."""

import grp
import ipaddress
import json
import os
import pwd
import secrets
import shutil
import socket
import stat
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

PG_BIN = Path("/usr/lib/postgresql/18/bin")
ROLES = ("pool_owner", "pool_writer", "pool_access", "pool_watch",
         "pool_ledger", "pool_tools", "pool_sampler")
POOL = "proof"


def _run(command, *, input=None, env=None, timeout=45, cwd=None):
    try:
        result = subprocess.run(
            command, input=input, env=env, cwd=cwd, capture_output=True, timeout=timeout, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError("A PostgreSQL fixture command did not finish.") from error
    if result.returncode:
        raise RuntimeError("A PostgreSQL fixture command failed.")
    return result.stdout


def docker_ip():
    raw = _run(["ip", "-j", "-4", "address", "show", "dev", "docker0"])
    rows = json.loads(raw)
    for row in rows:
        for address in row.get("addr_info", []):
            if address.get("family") == "inet" and address.get("scope") == "global":
                ip = ipaddress.ip_address(address["local"])
                if ip.version == 4 and not ip.is_loopback:
                    return str(ip)
    raise RuntimeError("Docker bridge has no usable IPv4 address.")


def _port(address):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind((address, 0))
        return listener.getsockname()[1]


def _write(path, data, mode=0o600):
    with path.open("xb") as output:
        output.write(data)
        output.flush()
        os.fchmod(output.fileno(), mode)
        os.fchown(output.fileno(), 0, 0)


def _server_certificate(ca, directory, address):
    cert, key = ca / "ca.crt", ca / "ca.key"
    if any(path.is_symlink() or not path.is_file() for path in (cert, key)):
        raise RuntimeError("The temporary PostgreSQL CA files are missing.")
    ext = directory / "server.ext"
    ext.write_text(
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
        f"subjectAltName=IP:{address},DNS:localhost\n",
        encoding="ascii",
    )
    csr, server_key, server_cert = directory / "server.csr", directory / "server.key", directory / "server.crt"
    _run(["openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
          "-nodes", "-keyout", str(server_key),
          "-out", str(csr), "-subj", "/CN=managed-release-postgres"])
    _run(["openssl", "x509", "-req", "-in", str(csr), "-CA", str(cert), "-CAkey", str(key),
          "-CAcreateserial", "-out", str(server_cert), "-days", "2", "-sha256", "-extfile", str(ext)])
    _run(["openssl", "verify", "-CAfile", str(cert), "-verify_ip", address, str(server_cert)])
    return server_cert, server_key


class _Cluster:
    def __init__(self, directory, address, port):
        self.directory = directory
        self.address = address
        self.port = port
        self.data = directory / "data"
        self.sockets = directory / "sockets"
        self.started = False

    def start(self, certificate, key):
        account = pwd.getpwnam("postgres")
        group = grp.getgrnam("postgres")
        os.chown(self.directory, account.pw_uid, group.gr_gid)
        self.sockets.mkdir(mode=0o700)
        os.chown(self.sockets, account.pw_uid, group.gr_gid)
        _run(["runuser", "-u", "postgres", "--", str(PG_BIN / "initdb"), "-D", str(self.data),
              "--username=postgres", "--auth-local=peer", "--auth-host=scram-sha-256",
              "--no-locale", "--encoding=UTF8"])
        server_cert, server_key = self.data / "server.crt", self.data / "server.key"
        shutil.copyfile(certificate, server_cert)
        shutil.copyfile(key, server_key)
        os.chown(server_cert, account.pw_uid, group.gr_gid)
        os.chown(server_key, account.pw_uid, group.gr_gid)
        server_cert.chmod(0o600)
        server_key.chmod(0o600)
        with (self.data / "postgresql.conf").open("a", encoding="ascii") as config:
            config.write(
                f"\nlisten_addresses = '{self.address}'\n"
                f"port = {self.port}\n"
                f"unix_socket_directories = '{self.sockets}'\n"
                "ssl = on\n"
                "ssl_min_protocol_version = 'TLSv1.2'\n"
                "ssl_cert_file = 'server.crt'\n"
                "ssl_key_file = 'server.key'\n"
                "password_encryption = 'scram-sha-256'\n"
                "log_statement = 'none'\n"
                "log_min_error_statement = 'panic'\n"
            )
        with (self.data / "pg_hba.conf").open("w", encoding="ascii") as hba:
            hba.write(
                "local all postgres peer\n"
                "local all all reject\n"
                "hostssl all all samenet scram-sha-256\n"
            )
        log = self.directory / "postgres.log"
        _run(["runuser", "-u", "postgres", "--", str(PG_BIN / "pg_ctl"), "-D", str(self.data),
              "-l", str(log), "-w", "-t", "30", "start"], timeout=40)
        self.started = True

    def admin(self, sql):
        return _run(["runuser", "-u", "postgres", "--", str(PG_BIN / "psql"), "-X", "-q", "-v",
                     "ON_ERROR_STOP=1", "-h", str(self.sockets), "-p", str(self.port), "-d", "postgres"],
                    input=sql.encode())

    def stop(self):
        if self.started:
            try:
                _run(["runuser", "-u", "postgres", "--", str(PG_BIN / "pg_ctl"), "-D", str(self.data),
                      "-m", "fast", "-w", "-t", "20", "stop"], timeout=25)
            finally:
                self.started = False


def _setup(release, provision, alias):
    entry = release / "commands" / "database.mjs"
    if entry.is_symlink() or not entry.is_file():
        raise RuntimeError("The packaged database command is missing.")
    env = os.environ.copy()
    env.update(POOL_NAME=POOL, POOL_WATCH_ALIAS_FILE=str(alias),
               POOL_DATABASE_URL_FILE=str(provision / "owner.dsn"))
    if "NODE_EXTRA_CA_CERTS" not in env:
        raise RuntimeError("Node trust for the synthetic PostgreSQL CA is missing.")
    _run(["node", str(entry), "init"], env=env, cwd=release, timeout=60)


@contextmanager
def provision(host: Path, release: Path, ca: Path):
    """Start PostgreSQL, initialize the packaged schema, and yield Access's URL."""
    if os.geteuid() != 0 or not PG_BIN.joinpath("initdb").is_file():
        raise RuntimeError("The hosted proof requires root and PostgreSQL 18.")
    host, release, ca = Path(host), Path(release), Path(ca)
    if (not host.is_absolute() or host.is_symlink() or not host.is_dir()
            or host.stat().st_uid != 0 or stat.S_IMODE(host.stat().st_mode) != 0o700
            or not release.is_absolute() or release.is_symlink() or not release.is_dir()
            or not ca.is_absolute() or ca.is_symlink() or not ca.is_dir()):
        raise RuntimeError("The PostgreSQL fixture paths are invalid.")
    address = docker_ip()
    port = _port(address)
    inputs = host / "inputs"
    provision_files = host / "provision"
    inputs.mkdir(mode=0o700, exist_ok=True)
    provision_files.mkdir(mode=0o700, exist_ok=True)
    for directory in (inputs, provision_files):
        if (directory.is_symlink() or not directory.is_dir() or directory.stat().st_uid != 0
                or stat.S_IMODE(directory.stat().st_mode) != 0o700):
            raise RuntimeError("The PostgreSQL fixture directory is not private.")
    temp = Path(tempfile.mkdtemp(prefix="managed-release-pg-"))
    cluster = _Cluster(temp, address, port)
    try:
        server_cert, server_key = _server_certificate(ca, temp, address)
        cluster.start(server_cert, server_key)
        passwords = {role: secrets.token_hex(24) for role in ROLES}
        statements = [
            f"CREATE ROLE {role} LOGIN PASSWORD '{passwords[role]}';"
            for role in ROLES
        ]
        statements.append("CREATE DATABASE managed OWNER pool_owner;")
        cluster.admin("\n".join(statements) + "\n")
        _write(inputs / "watch-alias.key", secrets.token_bytes(32))
        urls = {
            role: f"postgresql://{role}:{passwords[role]}@{address}:{port}/managed?sslmode=verify-full"
            for role in ROLES
        }
        _write(provision_files / "owner.dsn", (urls["pool_owner"] + "\n").encode())
        for role, filename in (("pool_writer", "writer.dsn"), ("pool_watch", "watch.dsn"),
                               ("pool_ledger", "ledger.dsn"), ("pool_tools", "tools.dsn")):
            _write(inputs / filename, (urls[role] + "\n").encode())
        _write(provision_files / "sampler.dsn", (urls["pool_sampler"] + "\n").encode())
        _setup(release, provision_files, inputs / "watch-alias.key")
        yield urls["pool_access"]
    finally:
        try:
            cluster.stop()
        finally:
            shutil.rmtree(temp, ignore_errors=True)


def compete(task: Path):
    """Use the real lease adapter to prove a second owner is refused."""
    ready = task / "ready"
    dsn = task / "pools.dsn"
    if (not ready.is_file() or not ready.read_text(encoding="ascii").strip().isdigit()
            or dsn.is_symlink() or not dsn.is_file()):
        raise RuntimeError("The managed task is not ready for the lease check.")
    source = Path(__file__).with_name("compete.mjs").read_text()
    env = os.environ.copy()
    env["PROOF_DSN_FILE"] = str(dsn)
    env["PROOF_OWNER_FILE"] = str(task / "owner")
    env["PROOF_READY_FILE"] = str(ready)
    checkout = Path(__file__).resolve().parents[5]
    _run(["node", "--input-type=module", "-e", source], env=env,
         cwd=checkout / "workers" / "pools", timeout=20)


def check_routes(host, task, at):
    """Check only the row the installed status command just confirmed."""
    dsn = urlsplit((task / "watch.dsn").read_text().strip())
    assert dsn.username == "pool_watch" and dsn.path == "/managed" and dsn.password
    assert dsn.query == "sslmode=verify-full" and dsn.hostname and dsn.port
    # libpq needs its own CA path. Keep the generated password off argv and env.
    with tempfile.TemporaryDirectory(dir=host) as private:
        password = Path(private) / "pgpass"
        _write(password, f"{dsn.hostname}:{dsn.port}:managed:pool_watch:{dsn.password}\n".encode())
        raw = _run([str(PG_BIN / "psql"), "-XAtqw", "-v", "ON_ERROR_STOP=1",
                    "-h", dsn.hostname, "-p", str(dsn.port), "-U", "pool_watch", "-d", "managed"],
                   env={"PGPASSFILE": str(password), "PGSSLMODE": "verify-full",
                        "PGSSLROOTCERT": os.environ["NODE_EXTRA_CA_CERTS"]},
                   input=f"SELECT payload FROM pool_watch.watch_readings WHERE at_ms={int(at)};".encode())
    verify_routes(json.loads(raw), at)


def verify_routes(row, at):
    assert row["regular"] is True and not row.get("unavailable") and row["at"] == at
    routes = row["routes"]
    assert len(routes) == len({r["account"] for r in routes}) == 2
    for route in routes:
        assert route["provider"] == "codex" and route["model"] == "gpt-5"
        assert route["healthy"] is True and route["connected"] is True and not route.get("unavailable")
        assert 0 <= at - route["observedAt"] < 120_000
        assert sorted(w["periodMs"] for w in route["windows"]) == [18_000_000, 604_800_000]
        for window in route["windows"]:
            assert 0 <= at - window["observedAt"] < 120_000 and window["resetAt"] > at
