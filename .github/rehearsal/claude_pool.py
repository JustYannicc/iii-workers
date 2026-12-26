"""A later-release pool with one Codex and one Claude account, both with only weekly limits."""
import json
import subprocess
import time

import database
import fixtures
import gateway
import gateway_cases
import inside
import inside_calls
import observe
import operator_check
import routes
import sampling

OPUS, SONNET = "claude-opus-5-6", "claude-sonnet-5-6"
MESSAGES = "/v1/messages"
WINDOWS = ["seven_day", "seven_day_opus", "seven_day_sonnet"]
# Made-up dollars per million tokens. Every made-up answer reports three tokens in and two out.
RATES = {OPUS: {"input": 7, "output": 31}, SONNET: {"input": 2, "output": 11}}


def configure(host):
    """a1 stays Codex. a2 becomes a Claude subscription without a five-hour limit."""
    path = host / "inputs/accounts.json"
    accounts = json.loads(path.read_bytes())
    accounts[1].update(provider="claude", models=[
        {"model": model, "aliases": [], "restriction": None} for model in (OPUS, SONNET)])
    path.write_text(json.dumps(accounts, separators=(",", ":")) + "\n")
    path = host / "inputs/egress.json"
    egress = json.loads(path.read_bytes())
    egress["hosts"] = ["chatgpt.com", "api.anthropic.com"]
    path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")
    (host / "engine/state/weekly-only").touch()
    (host / "engine/state/publish-both").touch()


def declare(host, release, project, task):
    """Draft from what the proxy saw, compare with the plan written here, then install it."""
    inputs = host / "inputs"
    start = time.time_ns() // 1_000_000
    end = start + 7 * 86_400_000
    command = sampling.draft_command(project, start, end)
    until = time.monotonic() + 150
    while True:
        try:
            sampling.check_draft(release, command)
            break
        except subprocess.CalledProcessError:
            assert time.monotonic() < until, "The packaged draft check never passed"
            time.sleep(3)
    draft = inputs / "draft.json"
    subprocess.run([*command, "--output", draft], cwd=release, capture_output=True, check=True, timeout=60)
    codex, claude = json.loads(draft.read_bytes())["accounts"]
    assert codex["provider"] == "codex" and codex["codexWindows"] == ["secondary"] and "claudeWindows" not in codex
    assert claude["provider"] == "claude" and sorted(claude["claudeWindows"]) == WINDOWS
    assert "codexWindows" not in claude and [row["model"] for row in claude["models"]] == [OPUS, SONNET]
    draft.rename(inputs / "expected-inventory.json")
    (host / "provision/sampler.dsn").rename(inputs / "sampler.dsn")
    print("The packaged draft declared both accounts without a five-hour limit")


def sent(host):
    path = host / "engine/state/claude-models"
    return path.read_text().split() if path.exists() else []


def message(key, model):
    body = json.dumps({"model": model, "max_tokens": 32, "stream": True,
                       "messages": [{"role": "user", "content": "hello"}]}).encode()
    headers = {**gateway_cases.headers(key), "anthropic-version": "2023-06-01"}
    return inside_calls.request(MESSAGES, body, headers)


def served(host, key, model):
    before = sent(host)
    status, _, body = message(key, model)
    assert status == 200 and b"message_stop" in body
    assert sent(host) == [*before, model]


def rates(cluster):
    """An installed pool downloads no prices. Put made-up ones where a site could have them."""
    table = json.dumps({json.dumps(["claude", model], separators=(",", ":")): cost for model, cost in RATES.items()})
    assert cluster.admin("SELECT count(*) FROM public.ledger_rates", db="managed").strip() == b"0"
    cluster.admin(f"INSERT INTO public.ledger_rates(retrieved,hash,rates) VALUES "
                  f"((floor(extract(epoch FROM clock_timestamp()))::bigint - 7200) * 1000, 'proof', '{table}'::jsonb)",
                  db="managed")


def priced(host, cluster):
    """Each model's turns carry that model's price."""
    end = time.monotonic() + 150
    while True:
        rows = cluster.admin("""
            SELECT turn->>'model', count(*), count(estimate), min(estimate), max(estimate) FROM public.ledger_attempts
            WHERE turn->>'provider' = 'claude' AND turn->>'status' = 'ok' GROUP BY 1 ORDER BY 1;
        """, db="managed").decode().split()
        found = {row.split("|")[0]: row.split("|")[1:] for row in rows}
        if {model: int(row[0]) for model, row in found.items()} == {model: sent(host).count(model) for model in RATES}:
            break
        assert time.monotonic() < end, "The ledger never recorded every turn of both models"
        time.sleep(3)
    for model, (turns, estimated, low, high) in found.items():
        wanted = (3 * RATES[model]["input"] + 2 * RATES[model]["output"]) / 1_000_000
        assert turns == estimated and abs(float(low) - wanted) < 1e-12 and abs(float(high) - wanted) < 1e-12
        print("Turns priced with the model's own rate", model, turns)


def family_limits(host, key):
    """A spent Opus week refuses Opus and leaves Sonnet, and the other way round."""
    state = host / "engine/state"
    for spent, refused, open_ in (("opus", OPUS, SONNET), ("sonnet", SONNET, OPUS)):
        switch = state / "claude-spent"
        switch.write_text(spent)
        switch.chmod(0o444)
        end = time.monotonic() + 200
        while True:
            before = sent(host)
            status, _, _ = message(key, refused)
            if status != 200:
                break
            assert time.monotonic() < end, "A spent family week was never noticed"
            time.sleep(5)
        assert status in (429, 503) and sent(host) == before
        served(host, key, open_)
        print("Spent week of", spent, "refused", refused, "with", status, "and still served", open_)
        switch.unlink()
        end = time.monotonic() + 200
        while message(key, refused)[0] != 200:
            assert time.monotonic() < end, "A free family week was never noticed"
            time.sleep(5)


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures = []
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        configure(host)
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, images, task, 2, host / "engine", False)
            declare(host, release, project, task)
            check(project, images, directory_only=True)
        task = tasks / "claude"
        with supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
            project, token = wait_ready(child, task, log, supervised_front=True)
            inside.private_only(project, child, token)
            gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
            print("Regular captures recorded with two weekly-only accounts")
            rates(cluster)
            key = inside_calls.signed_in_key(host)
            with gateway.observe_case(failures, "Codex account with only a week"):
                inside_calls.model_turn(host, cluster, key)
            with gateway.observe_case(failures, "both Claude models"):
                for model in (OPUS, SONNET):
                    served(host, key, model)
                print("Opus 5.6 and Sonnet 5.6 each reached the made-up provider under their own name")
            for model in (OPUS, SONNET):
                with gateway.observe_case(failures, "Claude Code with " + model):
                    before = len(sent(host))
                    operator_check.run_client(host, "claude", inside_calls.signed_in_key(host), model)
                    assert sent(host)[before:] == [model]
            with gateway.observe_case(failures, "price per model"):
                priced(host, cluster)
            # Not a requirement. The table says whether the design allows it.
            body = json.dumps({"model": OPUS, "input": "hello", "stream": False}).encode()
            print("A Claude model asked for over Codex's own route answers",
                  inside_calls.request(inside_calls.MODEL, body, gateway_cases.headers(key))[0])
            with gateway.observe_case(failures, "family limits"):
                family_limits(host, key)
            gateway.sample(release, task, time.time_ns() // 1_000_000)
            assert child.poll() is None and int((task / "ready").read_text()) == token
    if failures:
        print("Failed Claude checks", ", ".join(failures))
        raise AssertionError
