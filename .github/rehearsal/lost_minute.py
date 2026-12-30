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
    assert gap == str(2 * MINUTE)
    print("Lost one capture of the third week, the first one that showed a request. Seconds between its neighbours", int(gap) // 1000)


def left_by(cluster, began, token):
    """What a planned stop really left: the quarters without a seal, and the captures around it."""
    lost = [int(row) for row in one(cluster, f"""
        SELECT bucket FROM public.ledger_usage_losses WHERE generation = {token} ORDER BY bucket;""").split()]
    assert lost and lost[0] <= began and all(b - a == QUARTER for a, b in zip(lost, lost[1:]))
    assert began // QUARTER * QUARTER in lost
    assert one(cluster, f"SELECT count(*) FROM public.ledger_intervals WHERE bucket >= {lost[0]};") == "0"
    before, after = map(int, one(cluster, f"""
        SELECT max(at_ms) FILTER (WHERE at_ms <= {began}) || ' ' || min(at_ms) FILTER (WHERE at_ms > {began})
        FROM public.watch_readings WHERE payload::jsonb->>'unavailable' IS DISTINCT FROM 'true';""").split())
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
            if step == 1:
                trace = left_by(cluster, began, token)
            # Leaving this block is the planned stop: one signal, and a clean end.
            began = time.time_ns() // 1_000_000
        print("Planned stop ended cleanly after seconds", round(time.time() - began / 1000, 1))
''')
