"""Four seeded weeks with a planned stop of four minutes in the second one."""
import json

import inside
import inside_calls
import inside_replacements
import host_observer
import seeded_weeks
from cases import case, finish, open_front, wait_ready


def exercise(host, tasks, candidate, previous, cluster, supervise, _, cutoff):
    release = candidate.directory
    reader = host_observer.HostObserver(release)
    seeded_weeks.seed(host, cluster, cutoff)
    stop = cutoff - 18 * seeded_weeks.DAY + 3 * 3_600_000
    assert cluster.admin(f"""
        SELECT NOT EXISTS (SELECT FROM public.ledger_intervals WHERE bucket = {stop})
          AND NOT EXISTS (SELECT FROM public.watch_readings WHERE at_ms >= {stop + 120_000} AND at_ms < {stop + 360_000});
    """, db="managed").strip() == b"t"
    print("The second week holds a stop: four minutes without readings and one quarter without a record")

    def serve(task, project, token):
        assert inside.wait_front(child, token)["available"]
        return inside_calls.exercise(host, cluster)

    failures = []
    task = tasks / "weeks-stop"
    with case(failures, "weeks with a planned stop", release=release), \
            supervise(host, release, task, "--sampling-inputs", supervised_front=True, previous=previous) as (child, log):
        project, token = wait_ready(child, task, log)
        open_front(project, child, token)
        inside_replacements.active_generation(reader, task, project, token, 0, serve)
        seeded_weeks.panels(task, project, token, release, cluster, "stopped")

    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    config["policy"]["prices"] = []
    path.write_text(json.dumps(config, separators=(",", ":")) + "\n")
    task = tasks / "no-price-row"
    with case(failures, "a dial without any price row", release=release), \
            supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
        project, token = wait_ready(child, task, log)
        open_front(project, child, token)
        seeded_weeks.panels(task, project, token, release, cluster, "unpriced")
    finish(failures)
