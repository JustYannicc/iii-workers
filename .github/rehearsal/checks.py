"""Installed checks that need only the later release: no Slack token, secrets restart, leaver, policy, new engine."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import signal
import subprocess
import time
from urllib.parse import parse_qs, urlsplit

import database
import everything
import first_start
import fixtures
import gateway_cases
import gateway_wire
import host_observer
import inside
import inside_calls
import inside_provisioning
import inside_replacements
import observe
import outside
import routes
import sampling
import slack_delivery
from build import run
from cases import case, finish, open_front, wait_ready
from managed import reader_rules

FIXED_PORT = 28741
NO_TOKEN = "Slack has no usable token. The pool starts without it and Watch reports deliveryFailed."
STREAM = b'{"model":"gpt-5","input":"hello","stream":true}'


def reads(host):
    path = host / "engine/state/vault-reads"
    return path.read_text() if path.exists() else ""


def without_token(child, log, root, messages, slack):
    assert NO_TOKEN in log.read_text()
    end = time.monotonic() + 330
    said = reader_rules.SENTENCES["undelivered"]
    while not (slack_delivery.delivery_failed(root) and any(said in text for text in messages.texts())):
        assert child.poll() is None and time.monotonic() < end
        time.sleep(1)
    assert not slack.posts()
    print("No Slack token at all: the pool serves and the outside reader says a notice was not delivered")


def both_accounts(project):
    """The writer's own snapshot holds both accounts with every limit."""
    writer = observe.processes(project)["pools"]["Id"]
    end = time.monotonic() + 420
    while True:
        try:
            sampling.observations(writer, "complete")
            return
        except subprocess.CalledProcessError:
            assert time.monotonic() < end, "An account did not come back"


def secrets_process(project):
    engine = observe.processes(project)["engine"]
    found = []
    for line in run("docker", "top", engine["Id"], "-eo", "pid,comm").splitlines()[1:]:
        pid = int(line.split()[0])
        try:
            if "secrets" in Path(f"/proc/{pid}/exe").readlink().name:
                found.append(pid)
        except FileNotFoundError:
            continue
    assert len(found) == 1, "The secrets worker's process was not unique"
    return found[0]


# Requests are served again within this time, by themselves. The supervisor's own grace is 20 seconds.
SECRETS_GAP, NEAR_GRACE = 15, 12
# The pool keeps its check of all accounts this long. A request sent within it can pass and then fail on its way out.
KEPT_CHECK = 0.5


def recorded(cluster, state):
    """What reached the made-up provider, every request the pool recorded, and its open holds and charges."""
    rows = json.loads(cluster.admin("""
        SELECT json_object_agg(delivery, json_build_array(settled, status, input, output)) FROM (
          SELECT delivery, true AS settled, turn->>'status' AS status, turn->'input' AS input, turn->'output' AS output
          FROM public.ledger_attempts
          UNION ALL
          SELECT delivery, ready, turn->>'status', turn->'input', turn->'output'
          FROM public.gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week') records;
    """, db="managed").strip() or b"{}")
    provider, _, holds, charged, charged_at = gateway_cases.quota(cluster, state)
    return {"provider": provider, "rows": rows, "holds": holds, "charged": charged, "charged_at": charged_at}


def failed_on_the_way(cluster, state, before):
    """What a 502 left behind, and what is wrong with it. Right: the provider saw nothing, and the pool recorded
    and charged exactly this one request."""
    end = time.monotonic() + 5
    while True:
        after = recorded(cluster, state)
        new = [row for delivery, row in after["rows"].items() if delivery not in before["rows"]]
        if (len(new) == 1 and new[0][0] and after["holds"] == before["holds"]) or time.monotonic() > end:
            break
        time.sleep(0.05)
    print("A 502: provider requests", after["provider"] - before["provider"], "new records", new,
          "open holds", before["holds"], "to", after["holds"], "charged basis points", before["charged"], "to",
          after["charged"], "charged again", after["charged_at"] > before["charged_at"])
    wrong = []
    if after["provider"] != before["provider"]:
        wrong.append("the provider was asked")
    # Unknown usage. A refusal before the send is recorded with zeros instead.
    if not (len(new) == 1 and new[0][0] and new[0][1] in ("failed", "interrupted") and new[0][2:] == [None, None]):
        wrong.append("not one settled record with unknown usage")
    if after["holds"] != before["holds"] or after["charged_at"] <= before["charged_at"]:
        wrong.append("the estimate was not charged")
    return after, wrong


def kept_running(reader, before):
    """The host's own record: the same run, writer and launches."""
    now = reader._read()
    return all(now[key] == before[key] for key in
               ("runSequence", "launchOrdinal", "launches", "recovered", "generation", "lifecycle"))


def secrets_restart(host, cluster, child, reader, project, task, token):
    """New requests may be refused for a moment, with a 503. Nothing else may happen to the pool.

    A request sent within half a second of the kill may also get a 502, but only if the provider never saw it.
    """
    key = inside_calls.signed_in_key(host)
    inside_calls.model_turn(host, cluster, key)
    before, record, members = reads(host), reader._read(), observe.processes(project)
    state = host / "engine/state"
    slow = state / "slow-stream"
    old = secrets_process(project)
    started, answers, wrong, back = [], [], [], None
    with ThreadPoolExecutor(max_workers=1) as worker:
        slow.touch()
        try:
            running = worker.submit(drain, *stream(key), started)
            end = time.monotonic() + 20
            while not started:
                assert not running.done() and time.monotonic() < end
                time.sleep(0.05)
        finally:
            # Only the answer already running stays slow.
            slow.unlink()
        # The running answer is recorded and counted already.
        first = seen = recorded(cluster, state)
        killed = time.monotonic()
        os.kill(old, signal.SIGKILL)
        try:
            while (gone := time.monotonic() - killed) < 45:
                status, _, body = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
                answers.append((round(gone, 2), status))
                if status == 502:
                    seen, found = failed_on_the_way(cluster, state, seen)
                    wrong += found
                    # The Gateway says 502 in other words when it lost the pool's reply.
                    if b'"upstream_failed"' not in body:
                        wrong.append("not the pool's own 502")
                    if gone > KEPT_CHECK:
                        wrong.append(f"sent {gone:.3f} s after the kill")
                else:
                    seen = recorded(cluster, state)
                if back is None:
                    try:
                        if secrets_process(project) != old:
                            back = round(time.monotonic() - killed, 1)
                    except AssertionError:
                        pass
                # The made-up policy allows 60 requests a minute. Stay well below it.
                time.sleep(0.1 if gone < 2 else 1 if gone < 20 else 3)
        finally:
            print("Refused, seconds after the kill and status", [row for row in answers if row[1] != 200])
            print("Answers with 502:", sum(status == 502 for _, status in answers), "| wrong about them:", wrong or "nothing")
        # Once more at the end: nothing that was refused may have reached the provider later.
        sent = recorded(cluster, state)["provider"] - first["provider"]
        ended, complete = running.result(timeout=120)
    refused = [row for row in answers if row[1] != 200]
    last = refused[-1][0] if refused else 0
    served = next((at for at, status in answers if status == 200 and at > last), None) if refused else 0
    print("Secrets worker killed. Process back after seconds", back, "requests", len(answers), "refused", len(refused),
          "served again after seconds", served)
    if served and served > NEAR_GRACE:
        print("NEAR THE GRACE: the gap was longer than", NEAR_GRACE, "seconds")
    print("Requests served", len(answers) - len(refused), "requests at the provider", sent)
    print("Answer already running ended after seconds", round(ended - killed, 1), "complete", complete)
    both_accounts(project)
    inside_calls.model_turn(host, cluster, key)
    current = observe.processes(project)
    same = (child.poll() is None and int((task / "ready").read_text()) == token and kept_running(reader, record)
            and all(current[role]["Id"] == row["Id"] and current[role]["State"]["StartedAt"] == row["State"]["StartedAt"]
                    for role, row in members.items()))
    print("Both accounts back. Same pool, writer and containers", same, "store reads meanwhile",
          len(reads(host)) - len(before))
    assert back is not None, "The secrets worker did not come back"
    assert served is not None and served <= SECRETS_GAP, "Requests were refused for too long"
    assert same, "The pool was stopped or replaced"
    assert complete, "The running answer was cut off"
    assert not wrong, "A 502 that is not the known limit"
    assert sent == len(answers) - len(refused), "The provider saw another number of requests than were served"
    assert all(status in (502, 503) for _, status in refused), "A refusal other than 502 or 503"


def refused_first_read(host, child, reader, cluster, task, project, token, serve):
    """A new writer reads every record. The store refuses the very first of those reads once."""
    before = reads(host)
    switch = host / "engine/state/refuse-once"
    switch.touch()
    task, project, token = inside_replacements.replacement(
        child, reader, cluster, task, project, token, 0, 81, serve)
    both_accounts(project)
    since = reads(host)[len(before):]
    assert not switch.exists() and since.startswith("r") and since.count("r") == 1 and since.count("1") >= 2
    print("First read refused once after a replacement. Both accounts came back by themselves, reads", len(since))
    return task, project, token


def stream(key):
    """Seconds until a streamed answer ended, and whether it ended properly."""
    connection = HTTPConnection(inside_calls.HOST, inside_calls.PORT, timeout=60)
    connection.request("POST", inside_calls.MODEL, STREAM, gateway_cases.headers(key))
    reply = connection.getresponse()
    if reply.status != 200:
        print("The streamed request got status", reply.status)
        raise AssertionError
    return connection, reply


def drain(connection, reply, started):
    seen = b""
    try:
        while part := reply.read1(65536):
            seen += part
            if b"response.output_text.delta" in seen:
                started.append(time.monotonic())
    except (OSError, HTTPException):
        pass
    finally:
        connection.close()
    return time.monotonic(), b"response.completed" in seen


def running_answer(host, connector):
    """Someone who leaves loses an answer that is still running. The same answer completes for one who stays."""
    switch = host / "engine/state/slow-stream"
    # The made-up provider answers turns only once this file is there.
    (host / "engine/state/serve-turns").touch(exist_ok=True)
    person = connector.populate()
    switch.touch()
    try:
        for leaves in (False, True):
            key = inside_calls.signed_in_key(host)
            started = []
            with ThreadPoolExecutor(max_workers=1) as worker:
                answer = worker.submit(drain, *stream(key), started)
                end = time.monotonic() + 20
                while not started:
                    assert not answer.done() and time.monotonic() < end
                    time.sleep(0.05)
                asked = time.monotonic()
                if leaves:
                    connector.active(person, False)
                ended, complete = answer.result(timeout=120)
            print("Running answer, person leaves", leaves, "complete", complete, "seconds", round(ended - asked, 1))
            # Checked every 25 seconds with five seconds for the check itself.
            assert complete is not leaves and (not leaves or ended - asked < 35)
    finally:
        switch.unlink()
        connector.active(person, True)


def policy(host, **changes):
    path = host / "inputs/access.json"
    config = json.loads(path.read_bytes())
    config["policy"].update(changes)
    path.write_text(json.dumps(config, separators=(",", ":")))
    path.chmod(0o600)


def named_groups(host, cluster, connector):
    """Groups as Okta's guide shows them: no external ID, found by their name."""
    person = connector.find("Users", inside_provisioning.PERSON)
    groups = {}
    for name in ("Pool Blue", "Pool Admins"):
        groups[name] = connector.expect(201, "POST", "/scim/v2/Groups", {
            "schemas": [inside_provisioning.CORE + "Group"], "displayName": name})
        assert "externalId" not in groups[name]
        connector.change("Groups", groups[name], {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    key = inside_calls.signed_in_key(host)
    inside_calls.model_turn(host, cluster, key)
    connector.change("Groups", groups["Pool Blue"],
                     {"op": "remove", "path": f'members[value eq "{person["id"]}"]'})
    status, _, _ = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
    assert status == 401
    connector.change("Groups", groups["Pool Blue"], {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    print("A team found by its group's name serves, and taking the person out of the group ends their key")


def fixed_port(host):
    ports = []

    def forward(path, data, fields):
        reply = inside_calls.request(path, data, fields)
        if path == "/access/v1/admin/start" and reply[0] == 200:
            query = parse_qs(urlsplit(json.loads(reply[2])["url"]).query)
            ports.append(urlsplit(query["redirect_uri"][0]).port)
        return reply

    gateway_wire.cli(host, forward, ["admin", "status", "a1"])
    assert ports == [FIXED_PORT]
    print("An administrator signed in through the CLI on the fixed port", FIXED_PORT)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    slack_delivery.check_clock()
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures = []
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        run("cp", "-a", host / "engine", host / "engine-second")

        @contextmanager
        def pool(name, **options):
            """One pool of its own, ready and with Gateway serving."""
            task = tasks / name
            with supervise(host, release, task, "--sampling-inputs", supervised_front=True, provisioning=True,
                           **options) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, provisioning=True)
                yield child, log, task, project, token

        def fails(name, *expected, **options):
            with supervise(host, release, tasks / name, "--snapshot-only", expected_result=1, diagnose=False,
                           **options) as (child, log):
                assert child.wait(timeout=270) == 1
            text = log.read_text()
            assert all(line in text for line in expected) and "Managed pool ready" not in text
            first_start.acknowledge(release)

        # Everything below needs this one: it fills the directory and declares the accounts.
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            sampling.bootstrap(host, release, project, task, writer)
            check(project, images, directory_only=True)
        connector = inside_provisioning.Connector(host)

        with case(failures, "secrets worker, refused first read and leaver", release=release), \
                pool("serving") as (child, log, task, project, token):
            with case(failures, "secrets worker restart"):
                secrets_restart(host, cluster, child, host_observer.HostObserver(release), project, task, token)
            with case(failures, "first read refused once"):

                def serve(task, project, token):
                    assert inside.wait_front(child, token)["available"]
                    return inside_calls.exercise(host, cluster)

                refused_first_read(host, child, host_observer.HostObserver(release), cluster, task, project, token,
                                   serve)
            with case(failures, "leaver during a running answer"):
                running_answer(host, connector)

        with case(failures, "an account with credits", release=release), pool("credits") as (child, _, task, _, _):
            import credits
            key = inside_calls.signed_in_key(host)
            inside_calls.model_turn(host, cluster, key)
            credits.exercise(host, release, task, key, child)

        with case(failures, "a bad policy signs nobody out", release=release):
            with pool("policy-before"):
                key = inside_calls.signed_in_key(host)
            access = host / "inputs/access.json"
            good = access.read_bytes()
            try:
                endpoint = json.loads(good)["policy"]["authorizationEndpoint"]
                policy(host, authorizationEndpoint=endpoint + "?tenant=proof")
                fails("policy-bad", supervised_front=True, provisioning=True)
            finally:
                access.write_bytes(good)
            with pool("policy-after"):
                inside_calls.model_turn(host, cluster, key)
            print("A bad policy stopped the start. The key from before it still works.")

        with case(failures, "fixed sign-in port", release=release):
            policy(host, adminCallbackPort=FIXED_PORT)
            with pool("fixed-port"):
                fixed_port(host)

        with case(failures, "group by name", release=release):
            policy(host, teams=[{"group": {"displayName": "Pool Blue"}, "team": "proof"}],
                   admins=[{"displayName": "Pool Admins"}])
            with pool("group-by-name"):
                named_groups(host, cluster, connector)

        # Last of those that share an engine: it changes where Watch sends its notices.
        with case(failures, "Slack without a token", release=release):
            slack = everything.prepare_slack(host)
            (slack.folder / "token").unlink()
            with outside.installed(release) as messages, pool("no-token", slack=True) as (child, log, root, *_):
                without_token(child, log, root, messages, slack)
                # The reader's own teardown wants five heartbeats, one a minute.
                end = time.monotonic() + 360
                while messages.beats + messages.receiver.beats < 5:
                    assert time.monotonic() < end
                    time.sleep(1)

        with case(failures, "second new engine on a used host", release=release):
            (host / "engine").rename(host / "engine-first")
            (host / "engine-second").rename(host / "engine")
            fails("second-refused", "Engine trace settings are missing")
            task = tasks / "second"
            with supervise(host, release, task, "--snapshot-only", new_engine=True) as (child, log):
                wait_ready(child, task, log)
                assert "New engine directory. Created its trace settings." in log.read_text()
            print("A second new engine was refused without --new-engine and started with it")
    finish(failures)
