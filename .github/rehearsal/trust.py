"""A release built without any extra authority: which database certificates do the packaged programs accept?

A certificate from a public authority for a made-up database cannot be had here. So each program meets the real, public
test certificates of the authorities themselves, through a relay that passes on a handshake and no login.
"""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import time

import database
import fixtures
from build import run
from cases import case, clean, finish
from managed.task_files import prepare

HERE = Path(__file__).resolve().parent
PORT = 5432
PUBLIC = {
    "valid.x1.test-certs.letsencrypt.org": "Let's Encrypt",
    "global-root-g2.chain-demos.digicert.com": "DigiCert",
    "good.sca1a.amazontrust.com": "Amazon",
    "good.gtsr1.demosite.pki.goog": "Google",
}
EXPIRED = "expired.x1.test-certs.letsencrypt.org"
UNKNOWN, WRONG = "db.unknown.example", "db.wrong.example"
AUTHORITIES = ("ISRG Root X1", "ISRG Root X2", "DigiCert Global Root G2", "Amazon Root CA 1", "GTS Root R1", "GlobalSign",
               "USERTrust RSA Certification Authority", "Microsoft RSA Root Certificate Authority 2017", "Sectigo Public Server Authentication Root R46")
LOGINS = {"writer": "writer.dsn", "watch": "watch.dsn", "ledger": "ledger.dsn", "tools": "tools.dsn"}


def leaf(ca, folder, name, certified):
    ext, base = folder / (name + ".ext"), folder / name
    ext.write_text(f"subjectAltName=DNS:{certified}\nextendedKeyUsage=serverAuth\n")
    run("openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=MadeUp",
        "-keyout", f"{base}.key", "-out", f"{base}.csr")
    run("openssl", "x509", "-req", "-sha256", "-in", f"{base}.csr", "-CA", ca / "ca.crt", "-CAkey", ca / "ca.key", "-CAcreateserial",
        "-days", "1", "-extfile", ext, "-out", f"{base}.crt")
    return {"cert": f"{base}.crt", "key": f"{base}.key"}


def inputs_for(host, name):
    """A complete private input directory whose database has this name."""
    folder = host / ("inputs-" + name)
    run("cp", "-a", host / "inputs", folder)

    def url(login):
        return f"postgresql://pool_{login}:made-up@{name}:{PORT}/managed?sslmode=verify-full"

    for login, leafname in LOGINS.items():
        (folder / leafname).write_text(url(login) + "\n")
        (folder / leafname).chmod(0o600)
    origin = "https://login.example.org"
    policy = {"issuer": origin, "clientId": "made-up", "deviceEndpoint": origin + "/device", "tokenEndpoint": origin + "/token",
              "authorizationEndpoint": origin + "/authorize", "jwksUri": origin + "/keys", "verificationOrigin": origin, "acr": "mfa",
              "teams": [{"group": "g", "team": "t"}], "admins": ["a"], "toolsOnly": [], "entitlements": [],
              "maxConcurrent": 3, "staticPerMinute": 60}
    (folder / "access.json").write_text(json.dumps({"databaseUrl": url("access"), "scimDigest": "a" * 64, "policy": policy}))
    (folder / "access.json").chmod(0o600)
    return folder


def container(role, image, plan, name, address, extra):
    """The packaged worker with the files and settings the launcher would give it."""
    command = ["docker", "run", "--rm", "--detach", "--name", f"{role}-{name}", "--pull", "never", "--read-only", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges:true", "--user", "10001:10001", "--tmpfs", "/tmp",
               "--add-host", f"{name}:{address}"]
    for key, value in plan[role]["environment"].items():
        command += ["--env", f"{key}={value}"]
    for mount in plan[role]["volumes"]:
        command += ["--mount", f"type=bind,source={mount['source']},target={mount['target']}" + (",readonly" if mount["read_only"] else "")]
    if extra:
        command += ["--mount", f"type=bind,source={extra},target=/extra.crt,readonly", "--env", "NODE_EXTRA_CA_CERTS=/extra.crt"]
    run(*command, "--entrypoint", "node", image, "/opt/pool/worker/dist/index.js")


def verdicts(log, names, seconds):
    end = time.monotonic() + seconds
    while True:
        rows = [json.loads(line) for line in log.read_text().splitlines()]
        found = {name: sorted({row["verdict"] for row in rows if row["name"] == name}) for name in names}
        if all(found.values()) or time.monotonic() >= end:
            return found
        time.sleep(0.5)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    ca = work / "ca"
    # The release's Node without any extra authority, first in the PATH of root.
    os.environ.pop("NODE_EXTRA_CA_CERTS", None)
    (host / "bin").mkdir()
    shutil.copy("node_modules/.bin/node", host / "bin/node")
    os.environ["PATH"] = f"{host}/bin{os.pathsep}{os.environ['PATH']}"
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    (host / "inputs").mkdir(mode=0o700)
    (host / "inputs/watch-alias.key").write_bytes(secrets.token_bytes(32))
    (host / "inputs/watch-alias.key").chmod(0o600)
    fixtures.prepare(host, ca)

    address = database.docker_ip()
    certificates = host / "certificates"
    certificates.mkdir(mode=0o700)
    targets = {**{name: {"public": True} for name in (*PUBLIC, EXPIRED)},
               UNKNOWN: leaf(ca, certificates, UNKNOWN, UNKNOWN), WRONG: leaf(ca, certificates, WRONG, "db.other.example")}
    (certificates / "targets.json").write_text(json.dumps(targets))
    log = certificates / "relay.log"
    log.touch()
    authority = Path("/opt/pool-lab-ca.crt")
    authority.write_bytes((ca / "ca.crt").read_bytes())
    authority.chmod(0o444)
    names = tuple(targets)
    relay = subprocess.Popen(["node", HERE / "relay.mjs", address, str(PORT), certificates / "targets.json", log],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        assert relay.stdout.readline() == b"Relay listening\n"
        folders = {name: inputs_for(host, name) for name in names}
        plain = dict.fromkeys(PUBLIC, ["accepted"]) | dict.fromkeys((EXPIRED, UNKNOWN, WRONG), ["refused"])
        # With the made-up authority added, its certificate passes and the wrong name still does not.
        trusted = {UNKNOWN: ["accepted"], WRONG: ["refused"]}

        def judge(program, expected, found):
            for name, wanted in expected.items():
                print("CERTIFICATE", program, PUBLIC.get(name, {EXPIRED: "expired", UNKNOWN: "made-up authority", WRONG: "wrong name"}.get(name)),
                      "/".join(found[name]) or "never asked", "" if found[name] == wanted else "NOT AS EXPECTED")
            assert found == expected, "A certificate was judged differently"

        for role in ("access", "watch", "ledger"):
            for title, expected, extra in (("as built", plain, None), ("with the made-up authority added", trusted, authority)):
                with case(failures, f"{role} worker {title}"):
                    log.write_text("")
                    for name in expected:
                        task = tasks / f"{role}-{'plain' if extra is None else 'extra'}-{name}"
                        plan = prepare(folders[name], task, "proof", 90000, snapshot_only=True, backend=fixtures.BACKEND)
                        container(role, images[role], plan, name, address, extra)
                    try:
                        found = verdicts(log, expected, 40)
                    finally:
                        # Only these. The build's own registry runs beside them.
                        subprocess.run(["docker", "rm", "--force", *(f"{role}-{name}" for name in expected)], capture_output=True, check=False)
                    judge(f"{role} worker {title}", expected, found)

        with case(failures, "the writer's image"):
            # The packaged program for the writer's login, inside the writer's own image.
            for title, expected, extra in (("as built", plain, None), ("with the made-up authority added", trusted, authority)):
                log.write_text("")
                started = []
                for name in expected:
                    # One login each. The second file is the program's other login.
                    command = ["docker", "run", "--rm", "--pull", "never", "--read-only", "--cap-drop", "ALL", "--user", "0:0",
                               "--security-opt", "no-new-privileges:true", "--add-host", f"{name}:{address}",
                               "--mount", f"type=bind,source={release}/commands,target=/commands,readonly",
                               "--mount", f"type=bind,source={folders[name]},target=/inputs,readonly",
                               "--env", "POOL_DATABASE_URL_FILE=/inputs/writer.dsn", "--env", "ACCESS_CONFIG_FILE=/inputs/access.json"]
                    if extra:
                        command += ["--mount", f"type=bind,source={extra},target=/extra.crt,readonly", "--env", "NODE_EXTRA_CA_CERTS=/extra.crt"]
                    started.append(subprocess.Popen([*command, "--entrypoint", "node", images["pools"], "/commands/outbox.mjs"],
                                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
                results = [child.wait(timeout=60) for child in started]
                assert all(results), "A program believed it had reached a database"
                judge(f"writer's image {title}", expected, verdicts(log, expected, 5))

        hosts = Path("/etc/hosts")
        original = hosts.read_text()
        hosts.write_text(original + "".join(f"\n{address} {name}" for name in names) + "\n")
        try:
            with case(failures, "the commands on the host"):
                log.write_text("")
                started = [subprocess.Popen(["node", "commands/database.mjs", "init"], cwd=release, stdin=subprocess.DEVNULL,
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                            env={"PATH": os.environ["PATH"], "HOME": "/root", "POOL_NAME": "proof",
                                                 "POOL_WATCH_ALIAS_FILE": str(folders[name] / "watch-alias.key"),
                                                 "POOL_DATABASE_URL_FILE": str(folders[name] / "writer.dsn")}) for name in names]
                assert all(child.wait(timeout=60) for child in started)
                judge("database init on the host", plain, verdicts(log, names, 5))
            for name, title in ((UNKNOWN, "an unknown authority"), (WRONG, "a wrong name")):
                # What the person at the terminal reads.
                with case(failures, "a start with " + title, release=release):
                    task = tasks / ("start-" + name)
                    with supervise(host, release, task, "--snapshot-only", inputs=folders[name], expected_result=1,
                                   diagnose=False) as (child, output):
                        assert child.wait(timeout=270) == 1
                    said = output.read_text()
                    print("A START with", title, "says:", [line for line in said.splitlines()
                                                          if line.startswith(("Preflight ", "Cannot connect", "The database host"))])
                    assert "The database host answers." in said
                    clean(release)
        finally:
            hosts.write_text(original)

        with case(failures, "authorities every image knows"):
            ask = ("const c=require('node:crypto'),t=require('node:tls');const all=t.getCACertificates('default')"
                   ".map(x=>new c.X509Certificate(x).subject);const w=JSON.parse(process.argv[1]);"
                   "console.log(JSON.stringify([process.version,process.env.NODE_EXTRA_CA_CERTS??null,all.length,w.filter(n=>all.some(s=>s.includes(n)))]))")
            for role in ("access", "watch", "ledger", "pools", "gateway", "engine"):
                version, extra, count, known = json.loads(run("docker", "run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "node",
                                                              images[role], "-e", ask, json.dumps(AUTHORITIES)))
                print("AUTHORITIES", role, version, "extra", extra, "total", count, "missing", sorted(set(AUTHORITIES) - set(known)) or "none")
                assert extra is None and count > 100
    finally:
        relay.kill()
        relay.wait()
    finish(failures)
