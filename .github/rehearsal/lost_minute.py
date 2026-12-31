"""Turn the seeded weeks into a pool with an exact number, one lost capture and one real stop.

Run in the candidate's own checkout. Its Codex plan has a weekly limit alone, so the forecast names
an exact number of accounts. Three starts of one pool:
  1. four whole weeks: the exact number;
  2. after a planned stop, with one capture lost in the third week: the same number;
  3. after a second planned stop, with what the first one left behind moved into the fourth week."""
from pathlib import Path

here = Path("examples/pool-runtime/managed/tests/release_linux")


def edit(name, *pairs):
    text = (here / name).read_text()
    for old, new in pairs:
        assert text.count(old) == 1, (name, text.count(old), old)
        text = text.replace(old, new)
    (here / name).write_text(text)


# The provider's plan has no five-hour limit. A week without its length is no usable answer.
edit("usage.mjs", (
    "            primary_window: window(18000),\n"
    "            ...(complete && { secondary_window: window(604800) }),\n",
    "            primary_window: null,\n"
    "            secondary_window: complete ? window(604800) : {},\n"))
edit("snapshot.py", ("(2 if complete else 0)", "(1 if complete else 0)"))
# The draft names the limits of a plan that lacks the usual two.
edit("sampling.py", (
    '"bucket": "proof-" + slot, "shared": False}',
    '"bucket": "proof-" + slot, "shared": False, "codexWindows": ["secondary"]}'))
edit("reading.mjs", ("[18_000_000, 604_800_000]", "[604_800_000]"))
edit("weeks.mjs", (
    '      limit(account, "primary", short),\n', ""), (
    '    ["primary", "secondary"].map((name) => ({', '    ["secondary"].map((name) => ({'))

# What the page has to show. The figures were worked out from the seeded use beforehand.
edit("inside_panels.py", (
    '"complete": {"gauges": "about 42", "forecast": "minimum 2 3"}',
    '"complete": {"gauges": "ready 42", "forecast": "ready 2 3"}'), (
    '"damaged": {"gauges": "bound 43", "forecast": "minimum 2 3"}',
    # With a weekly limit alone a bound proves one account, or more than are paid for.
    '"damaged": {"gauges": "bound 43", "forecast": "minimum 1 3"}'))
edit("inside_panels.mjs", (
    "    assert.equal(row.largeRequests, true);\n"
    '    return `${complete ? "about" : "bound"} ${row.sparePercent}`;\n',
    "    assert.equal(row.largeRequests, undefined);\n"
    '    return `${complete ? "ready" : "bound"} ${row.sparePercent}`;\n'), (
    "      // A minimum and never a count to buy.\n",
    "      if (complete) {\n"
    '        assert.equal(row.quality, "ready");\n'
    "        assert.equal(row.reason, null);\n"
    "        assert.equal(row.required, least(people));\n"
    "        assert.equal(row.additional, least(people) - paid);\n"
    "        assert.equal(row.minimumAccounts, undefined);\n"
    "        continue;\n"
    "      }\n"
    "      // A minimum and never a count to buy.\n"), (
    "      assert.equal(row.reason, complete ? largeRequests : missingMinutes);\n",
    "      assert.equal(row.reason, missingMinutes);\n"), (
    "      assert.equal(row.minimumAccounts, least(people));\n    }\n",
    "      assert.equal(row.minimumAccounts, least(people) > paid ? least(people) : 1);\n    }\n"), (
    "    return `minimum ${rows.map((row) => row.minimumAccounts).join(\" \")}`;\n",
    "    return complete\n"
    "      ? `ready ${rows.map((row) => row.required).join(\" \")}`\n"
    "      : `minimum ${rows.map((row) => row.minimumAccounts).join(\" \")}`;\n"), (
    "  largeRequests,\n", ""))

text = (here / "seeded_weeks.py").read_text()
start = text.index("def exercise(")
(here / "seeded_weeks.py").write_text(text[:start] + '''MINUTE = 60_000


def one(cluster, query):
    return cluster.admin(query, db="managed").strip().decode()


def lose_capture(cluster, cutoff):
    """Take away the first capture that shows a request of the third week."""
    start = cutoff - 28 * DAY
    # The request ends 13 seconds after ten, and an answer is up to 71 seconds old.
    ended = cutoff - 9 * DAY + 40 * QUARTER + 13_000
    at = next(at for at in range(ended - 13_000, ended + 5 * MINUTE, MINUTE)
              if at - ((at - start) // MINUTE * 17) % 72 * 1000 >= ended)
    assert one(cluster, f"DELETE FROM public.watch_readings WHERE at_ms = {at} RETURNING at_ms;") == str(at)
    gap = one(cluster, f"""
        SELECT min(at_ms) FILTER (WHERE at_ms > {at}) - max(at_ms) FILTER (WHERE at_ms < {at})
        FROM public.watch_readings;""")
    print("Between the neighbours of the lost capture ms", gap)
    assert gap == str(2 * MINUTE)
    print("Lost one capture of the third week, the first one that showed a request. Seconds between its neighbours", int(gap) // 1000)


def clock(ms):
    return time.strftime("%H:%M:%S", time.gmtime(ms / 1000))


def next_quarter(child, seconds):
    """Wait until so many seconds after the next quarter hour begins."""
    begins = (time.time_ns() // 1_000_000 // QUARTER + 1) * QUARTER
    print("Waiting for the quarter", clock(begins))
    while time.time_ns() // 1_000_000 < begins + seconds * 1000:
        assert child.poll() is None
        time.sleep(0.5)


def left_by(cluster, began, token):
    """What a planned stop really left: the quarters without a seal, and the captures around it."""
    stop = began // QUARTER * QUARTER
    found = json.loads(one(cluster, f"""
        SELECT json_build_object(
          'counts', (SELECT json_build_object('generation', generation, 'first', first_bucket, 'next', next_bucket)
            FROM public.gateway_usage_progress),
          'ranges', (SELECT coalesce(json_agg(json_build_object('generation', generation, 'first', first_bucket,
              'through', through_bucket, 'opening', opening, 'finalized', finalized_at IS NOT NULL)
              ORDER BY first_bucket), '[]') FROM public.gateway_usage_ranges),
          'lost', (SELECT coalesce(json_agg(json_build_array(bucket, generation) ORDER BY bucket), '[]')
            FROM public.ledger_usage_losses),
          'sealed', (SELECT coalesce(json_agg(bucket ORDER BY bucket), '[]')
            FROM public.ledger_intervals WHERE bucket >= {stop - 2 * QUARTER}),
          'before', (SELECT max(at_ms) FROM public.watch_readings
            WHERE at_ms <= {began} AND payload::jsonb->>'unavailable' IS DISTINCT FROM 'true'),
          'after', (SELECT min(at_ms) FROM public.watch_readings
            WHERE at_ms > {began} AND payload::jsonb->>'unavailable' IS DISTINCT FROM 'true'));"""))
    print("The stop began", clock(began), "in the quarter", clock(stop), "and now it's",
          clock(time.time_ns() // 1_000_000), "at generation", token)
    print("What it left", json.dumps(found))
    lost = [bucket for bucket, generation in found["lost"] if generation == token]
    print("Marked as lost", [clock(bucket) for bucket in lost], "sealed since", [clock(b) for b in found["sealed"]],
          "captures around it", [clock(found[name]) for name in ("before", "after") if found[name]])
    # The writer counts from the quarter after the pool's first start. One before that is never marked or sealed.
    assert found["counts"]["first"] <= stop, "The stop fell before the first quarter that counts"
    assert lost and lost[0] <= stop <= lost[-1], "The stop's quarter isn't marked as lost"
    assert all(b - a == QUARTER for a, b in zip(lost, lost[1:])), "The lost quarters don't follow each other"
    assert time.time_ns() // 1_000_000 > lost[-1] + QUARTER, "The last lost quarter isn't over"
    assert not [bucket for bucket in found["sealed"] if bucket >= lost[0]], "A lost quarter has a seal"
    before, after = found["before"], found["after"]
    print("A planned stop left quarters without a seal:", len(lost), "and seconds between two captures:",
          round((after - before) / 1000))
    return lost, before, after


def move(cluster, cutoff, trace):
    """Put the same into the fourth week, where the first quarter has a request."""
    lost, before, after = trace
    target = cutoff - 2 * DAY + 40 * QUARTER
    shift = target - lost[0]
    sealed = one(cluster, f"""
        WITH gone AS (DELETE FROM public.ledger_intervals
          WHERE bucket BETWEEN {target} AND {target + (len(lost) - 1) * QUARTER} RETURNING cells)
        SELECT count(*) || ' ' || count(*) FILTER (WHERE jsonb_array_length(cells) > 0) FROM gone;""").split()
    print("Seals taken from the fourth week", sealed[0], "of them with use", sealed[1], "from", clock(target))
    assert int(sealed[0]) == len(lost) and int(sealed[1]) >= 1
    captures = int(one(cluster, f"""
        WITH gone AS (DELETE FROM public.watch_readings
          WHERE at_ms > {before + shift} AND at_ms < {after + shift} RETURNING at_ms)
        SELECT count(*) FROM gone;"""))
    print("Moved into the fourth week: quarters", len(lost), "captures", captures)


def exercise(host, tasks, candidate, previous, cluster, supervise, wait_ready, cutoff):
    release = candidate.directory
    seed(host, cluster, cutoff)
    began = trace = None
    for step, (name, mode) in enumerate((("whole", "complete"), ("lost-capture", "complete"), ("stop", "damaged"))):
        if step:
            stopped(cluster, cutoff)
        if step == 1:
            lose_capture(cluster, cutoff)
        if step == 2:
            move(cluster, cutoff, trace)
        task = tasks / name
        with supervise(host, release, task, "--sampling-inputs", supervised_front=True,
                       **({} if step else {"previous": previous})) as (child, log):
            project, token = wait_ready(child, task, log, supervised_front=True)
            if not step:
                # A new pool's Gateway waits for its first settings, and serves one request like the original.
                inside.private_only(project, child, token)
                inside_calls.exercise(host, cluster)
            assert inside.wait_front(child, token)["available"]
            print("START", step + 1, name)
            panels(task, project, token, release, cluster, mode)
            if not step:
                # The stop has to fall into a quarter that counts, so not into the pool's first one. This late in
                # the minute it takes a capture along: a gap short enough to fill, if the seal weren't missing.
                next_quarter(child, 55)
            if step == 1:
                # Only a quarter that is over can show that it gets no seal.
                next_quarter(child, 60)
                trace = left_by(cluster, began, token)
            # Leaving this block is the planned stop: one signal, and a clean end.
            began = time.time_ns() // 1_000_000
        print("Planned stop ended cleanly after seconds", round(time.time() - began / 1000, 1))
''')
