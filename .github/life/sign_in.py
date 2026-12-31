"""A new pool with exactly one Claude account, signed in, out and in again with the built package."""
import json
import time

import engine_log
import life
import life_member
import sampling
from cases import finish

MODELS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]


def all_models(pool, key, child):
    for model in MODELS:
        assert life.serves(pool.host, key, model, seconds=90, child=child)
    print("The account serves", MODELS)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        key = None
        with pool.case("a pool with exactly one Claude account", release=pool.release), pool.first() as (child, task, project, token):
            pool.directory(project)
            short = life.only_told("the report", lambda: life.writer_report(pool.release, task)[0])
            print("Operator report with nobody signed in", short)
            log = engine_log.EngineLog(project)
            log.read("before the sign-in")
            with pool.case("sign in as the guide says"):
                life_member.session(host, [
                    {"name": "status-before", "args": ["pools", "admin", "status", "k1"], "mentions": ["Account disconnected."]},
                    *life_member.sign_in("k1")])
                log.read("the sign-in")
                assert len(life.grants(host, "k1")) == 1
            key = life.key_of(host)
            with pool.case("the provider's answer in the operator report"):
                life.healthy_report(pool.release, task, ["claude"], child=child)
                all_models(pool, key, child)
            with pool.case("another account is refused on this slot"):
                life_member.session(host, [{"name": "sign-in-other", "args": ["pools", "sign-in", "k1"], "approve": "x1",
                                            "expected": 1, "mentions": ["Sign-in blocked (HTTP 409)"]}])
                log.read("the refused sign-in")
                assert len(life.grants(host, "x1")) == 1, "The other account never reached the provider"
                assert life.account_state(host, "k1") == "connected"
                all_models(pool, key, child)
            with pool.case("sign out and in again"):
                life_member.session(host, [
                    {"name": "disconnect", "args": ["pools", "admin", "disconnect", "k1"],
                     "mentions": ["Account disconnected. Routing has stopped"]},
                    {"name": "status-out", "args": ["pools", "admin", "status", "k1"],
                     "mentions": ["disconnected by an administrator"]}])
                log.read("the sign-out")
                status, _, _ = life.ask(key, MODELS[0])
                print("A request without any account answers", status)
                assert status != 200
                # From now on the sign-in ends within minutes, as a new one does within hours at a provider.
                life.switch(host, "life-k1", 300)
                life_member.session(host, life_member.sign_in("k1", again="-again"))
                log.read("the new sign-in")
                all_models(pool, key, child)
            with pool.case("the new sign-in renews itself"):
                with life.Load(key, MODELS) as load:
                    started = time.time()
                    for number in (1, 2):
                        ended = life.next_renewal(host, "k1", 260, child)["result"]
                        log.read(f"renewal {number}")
                        assert ended == "sent"
                    time.sleep(20)
                load.report("only one account", longest=30, since=started)
            with pool.case("draft and declaration"):
                life.declare(host, pool.release, project)
            with pool.case("nothing secret"):
                life.nothing_secret(host, tasks, project, pool.cluster)
            with pool.case("nothing secret in any read of the engine's log"):
                log.read("the end")
                log.judge(host)
        with pool.case("regular readings", release=pool.release), pool.run("sampled") as (child, task, project, token):
            log = engine_log.EngineLog(project)
            log.read("the second start")
            all_models(pool, key, child)
            life.recorded(pool.release, task, child=child)
            ended = life.next_renewal(host, "k1", 260, child)["result"]
            log.read("the renewal after it")
            assert ended == "sent"
            all_models(pool, key, child)
            life.healthy_report(pool.release, task, ["claude"], child=child)
            life.one_at_a_time(host)
            with pool.case("nothing secret in any read of the second engine's log"):
                log.read("the end")
                log.judge(host)
    finish(pool.failures)
