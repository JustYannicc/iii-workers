"""Run the installed release's own commands. The log is public, so a failure names only what is known to be fixed."""
import json
import re
import subprocess

SCRIPT = re.compile(r"(?:^|/)((?:commands|managed)/[a-z_-]+\.(?:mjs|py))$")
ACTION = re.compile(r"-{0,2}[a-z][a-z-]*")
# Each command's own sentences, by the file that says them. test_managed_packaged.py compares them.
SENTENCES = {
    "workers/pools/src/setup/sampling-status.ts": (
        "Sampling status timed out while connecting to Watch.",
        "Sampling status timed out while checking the live generation.",
        "Sampling status timed out while reading Watch history.",
        "Sampling status timed out while rechecking the live generation.",
        "Sampling status unavailable. Check the task, live generation and Watch history.",
    ),
    "workers/pools/src/setup/outbox.ts": (
        "Audit outbox check failed. Check the pool_writer and pool_access files, grants and search paths. "
        "Keep workers stopped.",
    ),
    "workers/pools/src/setup/database.ts": (
        "init failed. Check the private files, database role and prerequisites.",
        "Reconcile held grants without a pool before starting any writer.",
        "Run grant-restart-coverage as pool_writer, then rerun init.",
        "Restore public.gateway_usage_writer before rerunning init.",
        "Remove excessive pool_ledger privileges on public.gateway_usage_writer before rerunning init.",
    ),
    "examples/pool-runtime/managed/installed.py": (
        "Cannot draft inventory. Check the project, snapshot, slot observations, dates and new private path.",
        "Check the release, local runtime, engine file owners and modes, origin and service limits.",
        "Managed preflight refused: release_invalid",
        "Managed preflight refused: this release was built without a console",
        "Docker could not change the console. The pool was not touched.",
    ),
    "examples/pool-runtime/managed/console_host.py": (
        "The console does not answer yet. Check that the pool runs with --console. "
        "What it says itself (docker logs managed-pool-console-console-1):",
    ),
    "examples/pool-runtime/managed/host_control.py": (
        "Cannot verify managed project cleanup with Docker.",
        "Managed project containers remain. Verify shutdown and cleanup.",
        "Run on the dedicated host as root with a physical control directory.",
        "Another managed supervisor holds the host lock.",
        "No matching managed project awaiting reconciliation.",
        "Cannot verify or persist managed host control state.",
    ),
    "examples/pool-runtime/managed/outside_reader.py": (
        "Give one HTTPS address per line. Nothing was saved.",
        "The webhook did not accept a test message. Nothing was saved.",
        "The heartbeat address did not answer. Nothing was saved.",
        "Run the outside reader as root on the pool's host.",
        "The outside reader cannot start. Run setup as root, then check its private folder.",
    ),
}
FIXED = {sentence for sentences in SENTENCES.values() for sentence in sentences}
# The writer and host checker answers in JSON, also when it refuses.
CHECKER = {"invalid_arguments", "invalid_directory", "invalid_snapshot", "invalid_stop_marker", "missing_snapshot",
           "unreadable_snapshot", "future_snapshot", "stale_snapshot"}
MISSING = re.compile(r"subscription_windows_missing count=[1-9][0-9]{0,7}")


def known(line):
    """The part of this line that may be public, or None."""
    if line in FIXED or MISSING.fullmatch(line):
        return line
    try:
        answer = json.loads(line)
    except (ValueError, RecursionError):
        return None
    if type(answer) is dict:
        for word in (answer.get("reason"), answer.get("status")):
            if type(word) is str and word in CHECKER:
                return word
    return None


def name(command):
    """Which packaged command this is, without its private arguments, or None."""
    words = [str(word) for word in command]
    for place, word in enumerate(words):
        if script := SCRIPT.search(word):
            action = words[place + 1:place + 2]
            return " ".join([script[1], *(word for word in action if ACTION.fullmatch(word))])
    return None


def report(command, result):
    title = name(command)
    if title is None:
        return
    lines = [line.strip() for output in (result.stderr, result.stdout)
             for line in (output or b"").decode(errors="replace").splitlines() if line.strip()]
    print("Packaged command", title, "ended with exit code", result.returncode, flush=True)
    unknown = []
    for line in lines:
        if said := known(line):
            print("It says:", said, flush=True)
        else:
            unknown.append(len(line))
    if len(unknown) == 1:
        print("It says: an unknown line,", unknown[0], "characters", flush=True)
    elif unknown:
        print("It says:", len(unknown), "unknown lines,", sum(unknown), "characters", flush=True)
    elif not lines:
        print("It says nothing", flush=True)


def run(command, *, check=False, refusal=None, **options):
    """subprocess.run with both outputs as bytes. A failure other than the expected refusal is told, then stays one."""
    try:
        result = subprocess.run(command, capture_output=True, check=False, **options)
    except subprocess.TimeoutExpired as error:
        if title := name(command):
            print("Packaged command", title, "did not end within", error.timeout, "seconds", flush=True)
        raise
    as_expected = (result.returncode == 0 if refusal is None
                   else result.returncode == 1 and result.stderr == refusal)
    if not as_expected:
        report(command, result)
    if check:
        result.check_returncode()
    return result
