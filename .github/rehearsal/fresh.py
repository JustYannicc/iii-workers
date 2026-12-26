"""The guide's very first start on a machine that never had a pool, then eight minutes of nothing but serving."""
import hashlib
import json
import secrets
import time
from http.client import HTTPException

import database
import failed_look
import fixtures
import gateway_cases
import host_observer
import inside_calls
import inside_provisioning
import observe
import routes
from cases import case, finish, open_front, wait_ready

SECONDS = 480


def provisioning_password(host):
    """The site's own way: the digest goes into the policy, the password to whoever sends people."""
    scim = secrets.token_urlsafe(32)
    path = host / "inputs/access.json"
    config = json.loads(path.read_bytes())
    config["scimDigest"] = hashlib.sha256(scim.encode()).hexdigest()
    path.write_text(json.dumps(config, separators=(",", ":")))
    path.chmod(0o600)
    probe = host / "route-probe/input.json"
    probe.write_text(json.dumps({"scim": scim}))
    probe.chmod(0o444)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release = candidate.directory
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    failures = []
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        provisioning_password(host)
        trigger = failed_look.wrap(host)
        task = tasks / "first"
        began = time.monotonic()
        with case(failures, "the first start and eight minutes", release=release), \
                supervise(host, release, task, "--snapshot-only", supervised_front=True, console=True,
                          provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log)
            ready = time.monotonic()
            print("First start on this machine, ready after seconds", round(ready - began, 1))
            reader = host_observer.HostObserver(release)
            open_front(project, child, token, console=True, provisioning=True)
            before = {role: (row["Id"], row["State"]["StartedAt"]) for role, row in observe.processes(project).items()}
            inside_provisioning.Connector(host).populate()
            key = inside_calls.signed_in_key(host)
            inside_calls.model_turn(host, cluster, key)
            answers = {}
            while (at := time.monotonic() - ready) < SECONDS:
                assert child.poll() is None, f"The pool ended by itself {round(at)} seconds after it was ready"
                try:
                    status = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key),
                                                  timeout=20)[0]
                except (OSError, HTTPException) as error:
                    status = type(error).__name__
                if status != 200:
                    print("Second", round(at), "answer", status, flush=True)
                answers[str(status)] = answers.get(str(status), 0) + 1
                time.sleep(4)
            now = {role: (row["Id"], row["State"]["StartedAt"]) for role, row in observe.processes(project).items()}
            print("Answers in", SECONDS, "seconds", answers, "containers unchanged", now == before)
            assert set(answers) == {"200"} and now == before and int((task / "ready").read_text()) == token
            assert reader._read()["recovered"] == 0
            if failed_look.known(release):
                with case(failures, "one failed look of the supervisor"):
                    failed_look.exercise(reader, child, log, task, project, token, key, trigger)
            else:
                print("NOT TRIED: this release ends the pool over one failed look")
    finish(failures)
