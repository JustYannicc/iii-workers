"""Turn the seeded weeks into one running pool whose capture really fails to be written.

Run in the candidate's own checkout. No weeks are seeded and no row is deleted. A lock keeps one insert
of the sampler waiting until it gives up. The quarter hour around it has to get its seal all the same."""
from pathlib import Path

here = Path("examples/pool-runtime/managed/tests/release_linux")
text = (here / "seeded_weeks.py").read_text()
assert text.count("import inside_replacements\n") == 1
text = text.replace("import inside_replacements\n", "import observe\n")
start = text.index("def exercise(")
(here / "seeded_weeks.py").write_text(text[:start] + '''MINUTE = 60_000


def one(cluster, query):
    return cluster.admin(query, db="managed").strip().decode()


def clock(ms):
    return time.strftime("%H:%M:%S", time.gmtime(ms / 1000))


def now():
    return time.time_ns() // 1_000_000


def until(ms, child):
    while now() < ms:
        assert child.poll() is None
        time.sleep(0.05)


def keep_out(cluster):
    """Hold inserts into the captures' table, no reads, until one of the sampler has waited and given up."""
    sql = ["runuser", "-u", "postgres", "--", database.PG_BIN / "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
           "-h", cluster.sockets, "-p", str(cluster.port), "-d", "managed"]
    waited = {}
    with subprocess.Popen(sql, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as lock:
        try:
            lock.stdin.write(b"BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL transaction_timeout='45s'; "
                             b"LOCK TABLE public.watch_readings IN SHARE MODE; SELECT pg_backend_pid();\\n")
            lock.stdin.flush()
            owner = int(lock.stdout.readline())
            held = time.monotonic()
            while time.monotonic() - held < 35:
                rows = one(cluster, f"""
                    SELECT coalesce(json_agg(json_build_array(usename, split_part(btrim(query), ' ', 1))), '[]')
                    FROM pg_stat_activity WHERE {owner} = ANY(pg_blocking_pids(pid));""")
                here = {tuple(row) for row in json.loads(rows)}
                for who in here:
                    waited.setdefault(who, [time.monotonic() - held, 0])[1] = time.monotonic() - held
                if ("pool_sampler", "INSERT") in waited and ("pool_sampler", "INSERT") not in here:
                    break
                time.sleep(0.02)
            else:
                raise AssertionError(f"No insert of the sampler waited and gave up: {waited}")
        finally:
            # Closing stdin rolls the lock back on every path.
            lock.stdin.close()
    for (user, word), (first, last) in sorted(waited.items()):
        print(f"Waited at the lock: {user} {word}, seen from second {first:.2f} to {last:.2f}")
    print("Lock held for seconds", round(time.monotonic() - held, 1))
    assert set(waited) == {("pool_sampler", "INSERT")}, "The lock held up more than the captures"


def identity(cluster, project):
    writer = observe.processes(project)["pools"]
    lease = one(cluster, f"SELECT owner || ' ' || generation FROM public.pool_leases WHERE pool = '{database.POOL}';")
    return writer["Id"], writer["State"]["StartedAt"], writer["RestartCount"], lease


def exercise(host, tasks, candidate, previous, cluster, supervise, wait_ready, cutoff):
    release = candidate.directory
    task = tasks / "failed-write"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        # A new pool's Gateway waits for its first settings.
        inside.private_only(project, child, token)
        gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
        before = identity(cluster, project)
        # The writer seals only a quarter that began under it.
        bucket = (now() // QUARTER + 1) * QUARTER
        print("The quarter that counts begins", clock(bucket), "now", clock(now()))
        until(bucket + 5000, child)
        inside_calls.exercise(host, cluster)
        print("One request served in it", clock(now()))
        due = ((now() + 10_000) // MINUTE + 1) * MINUTE + 1000
        until(due - 4000, child)
        print("The capture due", clock(due), "is kept out")
        keep_out(cluster)
        time.sleep(1)
        told = [(row["code"], row["current"]) for row in observe.writer_snapshot(task, release, token)["rows"]
                if row["code"] in ("capture_unconfirmed", "recorded", "sampling", "waiting")]
        print("The writer says of it", told)

        closed = []
        while one(cluster, f"SELECT count(*) FROM public.ledger_intervals WHERE bucket = {bucket};") != "1":
            assert child.poll() is None
            assert now() < bucket + QUARTER + 5 * MINUTE, "The quarter got no seal within five minutes"
            state = inside.snapshot(token)
            if not state or state["history"][-1]["phase"] != "serving":
                closed.append(clock(now()))
            time.sleep(1)
        print("Sealed. Seconds after the quarter's end", round((now() - bucket - QUARTER) / 1000, 1))
        print("Looks a second apart at which the Gateway wasn't serving", len(closed), closed[:5])

        # At least one capture of the next quarter, so that the gap has both its edges.
        gateway.sample(release, task, bucket + QUARTER)
        rows = json.loads(one(cluster, f"""
            SELECT json_agg(at_ms ORDER BY at_ms) FROM public.watch_readings WHERE at_ms >= {bucket - MINUTE}
              AND payload::jsonb->>'regular' = 'true' AND payload::jsonb->>'unavailable' IS DISTINCT FROM 'true';"""))
        slots = [(at - 1000) // MINUTE for at in rows]
        missing = sorted(set(range(slots[0], slots[-1] + 1)) - set(slots))
        gaps = [(b - a) / 1000 for a, b in zip(rows, rows[1:]) if b - a >= 2 * MINUTE - 30_000]
        print("Captures missing", [clock(slot * MINUTE + 1000) for slot in missing], "seconds between the two around them", gaps)
        assert (due - 1000) // MINUTE in missing and len(missing) in (1, 2)
        assert len(gaps) == 1 and gaps[0] < 240

        facts = json.loads(one(cluster, f"""
            SELECT json_build_object(
              'seals', (SELECT count(*) FROM public.ledger_intervals WHERE bucket = {bucket}),
              'cells', (SELECT jsonb_array_length(cells) FROM public.ledger_intervals WHERE bucket = {bucket}),
              'attempts', (SELECT count(*) FROM public.ledger_attempts WHERE bucket = {bucket}),
              'open', (SELECT count(*) FROM public.gateway_outbox
                WHERE bucket = {bucket} AND turn->>'kind' IS DISTINCT FROM 'tool_week'),
              'unmatched', (SELECT count(*) FROM
                (SELECT delivery FROM public.gateway_usage_admissions WHERE bucket = {bucket}) a
                FULL JOIN (SELECT delivery FROM public.ledger_attempts WHERE bucket = {bucket}) r USING (delivery)
                WHERE a.delivery IS NULL OR r.delivery IS NULL),
              'lost', (SELECT count(*) FROM public.ledger_usage_losses WHERE bucket = {bucket}),
              'ranges', (SELECT count(*) FROM public.gateway_usage_ranges
                WHERE {bucket} BETWEEN first_bucket AND through_bucket),
              'past', (SELECT next_bucket > {bucket} AND generation = {token} FROM public.gateway_usage_progress));"""))
        print("The quarter", json.dumps(facts))
        assert facts["seals"] == 1 and facts["attempts"] >= 1 and facts["cells"] >= 1 and facts["past"] is True
        assert not any(facts[name] for name in ("open", "unmatched", "lost", "ranges"))
        after = identity(cluster, project)
        assert after == before and int((task / "ready").read_text()) == token
        print("The same writer, never started again, generation", token)
''')
