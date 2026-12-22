"""Inject two recoverable faults on this disposable ARM64 task only."""
import json
import os
import time

from build import run
import gateway_cases
import grace
import inside_calls
import observe
import trace_checks


def verify_restored(child, task, token, project, previous, key, since, history, *, reconnect=False):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        assert child.poll() is None
        state = history(token)
        events = state["history"]
        if state["available"] and events[-1]["at"] >= since:
            if not reconnect or any(event["phase"] == "reconnected" and event["at"] >= since for event in events):
                break
        time.sleep(0.05)
    else:
        raise TimeoutError("The original Gateway did not recover")
    assert state["firstAlarm"] is None and int((task / "ready").read_text()) == token
    code, _, body = inside_calls.request("/v1/models", headers=gateway_cases.headers(key))
    assert code == 200 and json.loads(body)["data"]
    served = time.time_ns() // 1_000_000
    current = observe.processes(project)
    for role in ("gateway", "pools"):
        original, now = previous[role], current[role]
        assert original["Id"] == now["Id"] and not now["RestartCount"]
        for field in ("Pid", "StartedAt"):
            assert original["State"][field] == now["State"][field]
    return served


def pause(host, cluster, child, task, project, token, history):
    before = observe.processes(project)
    key = inside_calls.signed_in_key(host)
    grace.fresh_grant(cluster, token)
    ready = task / "ready"
    suspended = False
    with grace.frozen(cluster) as start:
        while time.monotonic_ns() - start < 11_000_000_000:
            assert child.poll() is None
            if not ready.exists() and not history(token)["available"]:
                suspended = True
            time.sleep(0.05)
    resumed = time.time_ns() // 1_000_000
    assert suspended
    served = verify_restored(child, task, token, project, before, key, resumed, history)
    print("Database resumed after 11 s. Same writer and Gateway served again after ms", served - resumed)


def registration(engine):
    rows = trace_checks.call(engine, "engine::workers::list", {})["workers"]
    gateway, = [row for row in rows if row["name"] == "gateway" and row["status"] == "connected"]
    return gateway["id"]


def reconnect(host, child, task, project, token, history):
    assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
    before = observe.processes(project)
    key = inside_calls.signed_in_key(host)
    engine = before["engine"]
    previous = registration(engine["Id"])
    pid = inside_calls._node_pid(before["gateway"])
    # The SDK can open a second WebSocket to /otel on the same manager.
    # Interrupt only this Gateway's manager connections in one outage.
    namespace = ["nsenter", "--target", str(engine["State"]["Pid"]), "--net", "ss"]
    target = "127.0.0.1:39869"

    def connections():
        rows = run(*namespace, "-Htnp", "state", "established", "dst", target).splitlines()
        owned = [row for row in rows if f"pid={pid}," in row]
        print("Disposable Gateway manager sockets", len(owned))
        assert 1 <= len(owned) <= 2
        sources = set()
        for row in owned:
            endpoints = [field for field in row.split() if field.startswith("127.0.0.1:")]
            source, remote = endpoints
            assert remote == target and source != target and source.split(":")[1].isdigit()
            sources.add(source)
        assert len(sources) == len(owned)
        return sources

    sources = connections()
    assert sources == connections() and child.poll() is None
    started = time.time_ns() // 1_000_000
    for source in sources:
        run(*namespace, "-Kt", "src", source, "dst", target)
    served = verify_restored(child, task, token, project, before, key, started, history, reconnect=True)
    assert registration(engine["Id"]) != previous
    print("Gateway reconnected with a new worker ID. Same container served after ms", served - started)
