"""Observe the packaged sampler and inject one disposable journal hold."""
import time

import database
import sampling


def counts(cluster):
    # Read only aggregate counts. The extension is in the maintenance database.
    row = cluster.admin("""
        SELECT
          coalesce(sum(calls) FILTER (WHERE userid='pool_sampler'::regrole
            AND query LIKE '%pg_try_advisory_xact_lock%'), 0),
          coalesce(sum(calls) FILTER (WHERE userid='pool_writer'::regrole
            AND query LIKE '%pg_catalog.pg_locks%objsubid%AS shared%'), 0),
          coalesce(sum(calls) FILTER (WHERE userid='pool_writer'::regrole
            AND query LIKE '%SELECT account,id::text AS id%FROM %pool_account_audit%reconciled_at IS NULL%'), 0),
          coalesce(sum(calls) FILTER (WHERE userid='pool_writer'::regrole
            AND query LIKE '%SELECT account,floor(%AS since%FROM %pool_account_audit%reconciled_at IS NULL%'), 0)
        FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname='managed');
    """)
    challenge, answer, checks, reports = map(int, row.strip().split(b"|"))
    return challenge, answer, checks, reports


def reports_lost(release, revision):
    """Whether this release's writer also asks the journal for its report. Only the earlier build may not."""
    # The oldest release a rehearsal upgrades from has no outside reader, so no such file either.
    rules = release / "managed/reader_rules.py"
    found = rules.is_file() and "UNLISTED_MS" in rules.read_text(encoding="utf-8")
    assert found or revision == 1, "The candidate must report lost accounts from the journal"
    return found


def settled(cluster, inventories):
    """The counts, and what the writer said about its scheduled inventories by then."""
    for _ in range(5):
        # The writer says that an inventory ended right after it has asked for its
        # report. One that ends meanwhile would be in only one of the two.
        finished = inventories()
        found = counts(cluster)
        if inventories() == finished:
            return (*found, finished)
    raise TimeoutError("Scheduled inventories kept ending during the count")


def first_inventory(inventories):
    """Wait until the writer has finished one inventory, so that there is a minute to count from."""
    # The one at its start fails while the proxy isn't up yet. The next starts at
    # second 35, at most a minute later, and has 20 seconds.
    end = time.monotonic() + 90
    while inventories().good is None:
        if time.monotonic() >= end:
            raise TimeoutError("The writer finished no inventory")
        time.sleep(1)


# The slots missed so far in this whole rehearsal, over every installed release.
missed = set()


def count_missed(slot, word):
    """Name a missed inventory and count it. One passes in a rehearsal."""
    missed.add(slot)
    at = time.strftime("%H:%M:35 UTC", time.gmtime(slot * 60))
    # It is rare. A fixed line, so that it can be counted.
    print(f"::warning title=Scheduled inventory missed::The scheduled inventory of {at} gave nothing ({word}).", flush=True)
    assert len(missed) == 1, "A second scheduled inventory was missed in this rehearsal"


def excuse(slot, word, reading):
    """Accept one missed inventory in a rehearsal, if the proxy's own reader stood in for it."""
    if slot in missed:
        return
    count_missed(slot, word)
    # It reads an account once its last reading is 75 seconds old. That is about 15 seconds after the slot,
    # or later in the first minute of a pool, whose last reading is the one at its start.
    reading(since=slot * 60_000 + 35_000, aged=True)
    print("The proxy's own reader replaced it before any reading was 80 seconds old")


def begin_pair(cluster, startup, inventories, reading):
    first_inventory(inventories)
    for _ in range(4):
        # Pools starts before the supervisor publishes readiness. Keep the
        # startup challenge but count lookups only across two future ticks.
        # The previous tick can start through second 6 and run for 30 seconds.
        phase = time.time() % 60
        # Each look takes a moment, so begin none that could end after second 55.
        if phase < 40 or phase >= 53:
            time.sleep((40 - phase) % 60)
        slot = int(time.time() // 60)
        while inventories().good != slot and time.time() % 60 < 52:
            time.sleep(1)
        start = time.time_ns() // 1_000_000
        lookups = settled(cluster, inventories)[2:]
        now = time.time_ns() // 1_000_000
        assert 40_000 <= start % 60_000 < 55_000 and slot == start // 60_000 == now // 60_000
        if lookups[-1].good == slot:
            return (*startup[:2], *lookups), now
        # Count only from a good inventory, or a missed one here would go unseen.
        # One that is still running ends within 21 seconds.
        time.sleep(max(0, slot * 60 + 57 - time.time()))
        found = inventories()
        assert found.last == slot, "The writer made no inventory in the minute before the count"
        if found.missed == slot:
            excuse(slot, found.word, reading)
    raise TimeoutError("No scheduled inventory ended in time to begin the count")


def confirm(cluster, before, ticks, inventories, reporting, reading):
    after = settled(cluster, inventories)
    challenge, answer, checks, reports = (end - start for start, end in zip(before[:-1], after[:-1], strict=True))
    was, now = before[-1], after[-1]
    slots, misses = now.last - was.last, now.misses - was.misses
    if now.missed is not None and now.missed > was.last:
        # The writer's number stays if it was at this word before the count already.
        misses = max(misses, 1)
    finished = slots - misses
    print("Sampler challenges", challenge, "writer confirmations", answer, "renewal queries", checks,
          "report queries", reports, "scheduled inventories", finished)
    if misses or not ticks - 1 <= slots <= ticks:
        print("Scheduled inventories at the start", tuple(was), "and now", tuple(now), "expected about", ticks - 1)
    assert (challenge, answer, checks) == (1, 1, ticks)
    # One inventory runs between two ticks. The next one can end inside the count
    # too. Each good one asks for the report once.
    assert ticks - 1 <= slots <= ticks
    assert reports == (finished if reporting else 0)
    if misses:
        assert misses == 1 and now.last - now.good <= 1, "Scheduled inventories were missed more than once"
        assert now.missed == now.last or now.missed in missed, "The reading after a missed inventory went unchecked"
        excuse(now.missed, now.word, reading)


def hold(cluster, token):
    # Only the disposable test database. Never change a Watch row or clear a hold.
    assert type(token) is int and token > 0
    result = cluster.admin(f"""
        SET ROLE pool_writer;
        INSERT INTO public.pool_account_audit(id,pool,generation,account,operation,phase,outcome,resolved_at)
        SELECT gen_random_uuid(),pool,generation,'a2','refresh','claimed','uncertain',clock_timestamp()
        FROM public.pool_leases WHERE pool='proof' AND generation={token} AND expires_at > clock_timestamp()
        RETURNING generation;
        SELECT account, phase FROM public.pool_account_audit
        WHERE pool='proof' AND reconciled_at IS NULL AND (outcome IS NULL OR outcome='uncertain');
    """, db="managed")
    assert result.splitlines() == [str(token).encode(), b"a2|claimed"]


def verify_override(cluster, token, release, task, project, container, previous, before, inventories, reporting,
                    reading):
    # A hold can block the next active vault read. Let the scheduled
    # probe at second 35 finish before changing the journal.
    sweep = previous - previous % 60_000 + 35_000
    time.sleep(max(0, sweep / 1000 - time.time()))
    sampling.observations(container, "complete", since=sweep, until=sweep + 20_000)
    boundary = time.time_ns() // 1_000_000
    assert sweep <= boundary < sweep + 20_000
    hold(cluster, token)
    start = time.time_ns() // 1_000_000
    sampling.observations(container, "complete", since=sweep, until=boundary, once=True)
    sampling.check_draft(release, sampling.draft_command(project, start, start + 7 * 86_400_000))
    assert time.time_ns() // 1_000_000 < sweep + 26_000
    print("Private journal confirmed one hold while the passive snapshot and draft check stayed healthy")
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        row = sampling.capture(sampling.status(release, task))
        assert row is not None
        at, age = row
        if at == previous:
            time.sleep(2)
            continue
        assert at > start and at // 60_000 == previous // 60_000 + 1
        sampling.observations(container, "complete", since=sweep, until=boundary, once=True)
        assert time.time_ns() // 1_000_000 < sweep + 60_000
        database.check_routes(task, at, held=True)
        confirm(cluster, before, 3, inventories, reporting, reading)
        print("Verified needs_reconciliation at", at, "age ms", age,
              "with no windows. Healthy accounts fell from two to one.")
        return
    raise TimeoutError("Missing regular capture after the journal hold")
