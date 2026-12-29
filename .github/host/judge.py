"""What these jobs say about the release, and nothing else. A job calls it with what it sees, the dry run with what a log says.
A limit follows from the run itself wherever there is one."""

PORTS = ("18317", "18372", "18375", "3113")
PROVIDERS = ("platform.claude.com", "api.anthropic.com", "auth.openai.com", "chatgpt.com")
WAITS = ("office_route", "address_check")


def outside_the_list(found):
    assert not found, "Something tried to leave that is not in the guide's list"


def ports_closed(answer):
    assert answer == [f"{port} closed" for port in PORTS], "A second machine reaches a port of the pool"


def none_open(ports):
    assert not ports, "A second machine reaches the engine around the host"


def expected_lines(opened=()):
    return ["api.ipify.org OPEN", *(f"{name} {'OPEN' if name in opened else 'closed'}" for name in PROVIDERS)]


def providers(host, container, opened=()):
    assert (host, container) == (expected_lines(opened), expected_lines(opened)), "The check of the providers says something else"


def six_dropped_and_refused(before, after, rejected):
    assert len(before) == len(after) == len(rejected) == 2, "The block did not give one line for the host and one for the container"
    assert before[0] == "IPv6 IS OPEN" and all(line.startswith("IPv6 closed:") for line in (*after, *rejected)), "IPv6 is not closed"
    # The guide reads the words after it: timed out means swallowed.
    assert "timed out" in after[0] and not any("timed out" in line for line in rejected), "The words for dropped and refused are not told apart"


def six_closed(lines):
    assert len(lines) == 2 and all(line.startswith("IPv6 closed:") and "timed out" not in line for line in lines), "IPv6 is not refused"


def message_arrived(code, texts, beats):
    assert code == 0 and texts == 1 and beats >= 1, "The outside reader's test message or heartbeat did not arrive"


def beats_go_on(beats, seconds):
    # One is due every minute, and the reader looks every five seconds whether it is time.
    assert beats >= seconds // 70, "The outside reader went silent"


def outcome(entry, wanted, found):
    assert wanted in (None, found), f"Without {entry} the pool {found}"


def waited(said, later, returned, away):
    assert len(said) == 1 and said[0] in WAITS and later == ["cleared"], "Expected one message for the wait and one for its end"
    assert returned <= away, "The return took longer than the outage"


def unnoticed(refused, closings, away):
    """A closing of seconds can still happen when a disk or a worker stalls. One every 15 seconds would be a fault."""
    assert closings * 60 <= away, "The pool closed again and again while its store was away"
    assert refused <= 2 * closings, "Requests were refused although the pool was open"


def start(entry, wanted, ready):
    assert wanted in (None, ready), f"A start without {entry} {'got ready' if ready else 'gave up'}"


def only_the_heartbeat_service_knows(beats, told):
    assert beats == 0, "Heartbeats arrived although their address was closed"
    assert told == 1, "The reader's own journal does not say it exactly once"


def none_refused(refused, requests, closings):
    """A lost answer or a name server that restarts closes nothing: the pool looks a second time before it closes."""
    # One look every three seconds or so for at least 45 seconds. Fewer than ten would prove little.
    assert requests >= 10, "Too few requests to say anything"
    assert refused == 0 and closings == 0, "The pool closed although nothing was wrong with it"


def moved(old_open, left_after):
    assert old_open == 4, "The check of the old addresses cannot say open"
    assert left_after is not None, "The old addresses never left the set"


def survived_the_crash(back):
    assert back is not None, "The name server did not come back"


def nothing_before_the_rules(tries, opened):
    assert tries > 0 and opened == 0, "Something got out before the rules stood"


def relay(states, provider, wanted):
    assert not any(provider), "A provider is open"
    assert states == [wanted] * 2, f"The relay is not {'open' if wanted else 'closed'}"


def way_back(before, after):
    assert not any(before) and all(after), "The way back did not open everything again"


def certificates(found, expected):
    assert found == expected, "A certificate was judged differently"
