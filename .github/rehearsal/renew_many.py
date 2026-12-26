"""Only the crowd: two accounts renew every eighty seconds, the other of each provider is free, and many ask at once."""
import crowd
import life
from cases import finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("first start", release=pool.release), pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)
        with pool.case("many requests at once", release=pool.release), pool.run("many") as (child, task, project, token):
            key = life.key_of(host)
            for model in SHARED:
                assert life.serves(host, key, model, seconds=60, child=child)
            with pool.case("while accounts renew"):
                crowd.exercise("many at once", host, pool.cluster, key, SHARED, ["a1", "k1"], 5, child)
            life.one_at_a_time(host)
            assert not life.held(pool.cluster)
            assert child.poll() is None and int((task / "ready").read_text()) == token
            print("The same writer ran through all of it")
    finish(pool.failures)
