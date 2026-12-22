"""Retire one front without spending Watch's or the writer's shutdown allowance."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import time

from managed.front_peer import require

DRAIN = 5
GATEWAY_END = DRAIN + 5
SETTINGS_END = GATEWAY_END + 10
FINAL_END = SETTINGS_END + 5


def drain(ops, ident, started, exited, forced):
    """An independent clock runs even if TERM or the exit check stalls."""
    if not exited.wait(max(0, started + DRAIN - time.monotonic())):
        forced.set()
        ops.kill(ident, started + GATEWAY_END)


def stop_gateway(ops, ident, deadline, history):
    exited, forced = Event(), Event()
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=1) as watchdog:
        alarm = watchdog.submit(drain, ops, ident, started, exited, forced)
        try:
            ops.term(ident, min(started + DRAIN, deadline))
        finally:
            # Only a positive exit observation can disarm escalation.
            require(ops.exited("gateway", ident, deadline) is True)
            exited.set()
            alarm.result()
    history("gateway_exit", "gateway_killed" if forced.is_set() else None)


def fence(channel, record):
    try:
        while channel.poll() != "closed":
            time.sleep(0.01)
        record("fenced", observed=channel.received_at)
        return True
    except Exception:
        return False
    finally:
        channel.disconnect()


def retire(ops, members, channel, decided, record, *, uncertain=False, quiesce=None):
    """Return true only after independent exit, removal and detachment evidence."""
    gateway = members.get("gateway")
    settings = members.get("settings")
    deadline = decided + GATEWAY_END
    reason = "gateway_removal_unverified"
    try:
        # Never wait for ACK CLOSE before TERM. A dead channel cannot
        # confirm the fence and is never reopened for another try.
        confirmed = channel is None
        with ThreadPoolExecutor(max_workers=1) as closer:
            closing = None
            if channel:
                try:
                    channel.send("CLOSE", decided)
                    closing = closer.submit(fence, channel, record)
                except Exception:
                    channel.disconnect()
            try:
                if gateway and gateway.started:
                    stop_gateway(ops, gateway.ident, deadline, record)
            finally:
                if channel:
                    confirmed = closing is not None and closing.result()
                    if not confirmed:
                        record("withdrawing", "fence_unconfirmed")
        if quiesce:
            require(quiesce(deadline) is True)
        if gateway:
            require(ops.remove("gateway", gateway.ident, deadline) is True)
            require(ops.detached(gateway.ident, deadline) is True and time.monotonic() < deadline)
            record("gateway_removed")
        if uncertain:
            record("blocked", "mutation_unconfirmed")
            return False
        reason = "settings_removal_unverified"
        deadline = decided + SETTINGS_END
        if settings:
            if settings.started:
                ops.stop_settings(settings.ident, deadline)
                require(ops.exited("settings", settings.ident, deadline) is True)
                record("settings_exit")
            require(ops.remove("settings", settings.ident, deadline) is True and time.monotonic() < deadline)
            record("settings_removed")
        reason = "attachments_unverified"
        deadline = decided + FINAL_END
        require(ops.released(deadline) is True and time.monotonic() < deadline)
        if not confirmed:
            record("blocked", "fence_unconfirmed")
            return False
        record("retired")
        return True
    except Exception:
        record("blocked", reason)
        return False
