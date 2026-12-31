"""Hold a notice claim at COMMIT while the packaged writer reports lease loss."""
from contextlib import contextmanager
import os
from pathlib import Path
import signal
import time
import uuid

import database
import grace


def prepare(cluster, delivery):
    # In this disposable cluster filter only the renewal statement, before it
    # locks anything, without changing the lease. Watch holds the row meanwhile.
    # A renewal passes such a lock, so without the filter the lease would go on.
    cluster.admin(f"""
        BEGIN;
        SET LOCAL lock_timeout = '5s';
        CREATE TABLE public.refuse_heartbeat (enabled boolean);
        GRANT SELECT ON public.refuse_heartbeat TO pool_writer, pool_sampler, pool_ledger;
        CREATE POLICY test_heartbeat ON public.pool_leases
          USING (current_user <> 'pool_writer'
                 OR current_query() NOT ILIKE '%UPDATE pool_leases AS lease%'
                 OR NOT EXISTS (SELECT FROM public.refuse_heartbeat WHERE enabled))
          WITH CHECK (true);
        ALTER TABLE public.pool_leases ENABLE ROW LEVEL SECURITY;
        CREATE FUNCTION public.hold_notice() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(10); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER hold_notice AFTER UPDATE ON pool_watch.watch_outbox
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
          WHEN (NEW.delivery_id = '{delivery}' AND NEW.status = 'claimed')
          EXECUTE FUNCTION public.hold_notice();
        INSERT INTO pool_watch.watch_outbox
          (delivery_id, dedupe_key, incident_id, kind, payload, available_at, created_at)
          VALUES ('{delivery}', 'notice:{delivery}', gen_random_uuid()::text, 'incident',
            '{{"action":"opened","kind":"disconnected","severity":"critical","provider":"codex",
              "additional":null,"guidanceUntil":null,"reset":null}}', 0, 0);
        COMMIT;
    """, db="managed")


def committing(cluster):
    until = time.monotonic() + 8
    while time.monotonic() < until:
        result = cluster.admin("""
            SELECT pid FROM pg_stat_activity
            WHERE datname='managed' AND usename='pool_watch' AND state='active'
              AND wait_event='PgSleep' AND query ILIKE 'COMMIT%' AND backend_xid IS NOT NULL;
        """).strip()
        if result:
            return int(result)
        time.sleep(0.05)
    raise TimeoutError("Watch did not reach the deferred claim trigger")


@contextmanager
def stalled(cluster, generation):
    delivery = uuid.uuid4()
    prepare(cluster, delivery)
    pid = committing(cluster)
    master = int((cluster.data / "postmaster.pid").read_text().splitlines()[0])
    proc = Path(f"/proc/{pid}")
    fd = os.pidfd_open(pid)
    try:
        assert cluster.started and master > 1
        assert (proc / "exe").samefile(database.PG_BIN / "postgres")
        assert f"PPid:\t{master}" in (proc / "status").read_text().splitlines()
        assert committing(cluster) == pid
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        try:
            until = time.monotonic() + 1
            while grace.process_state(pid) != "T":
                assert time.monotonic() < until
                time.sleep(0.002)
            cluster.admin("INSERT INTO public.refuse_heartbeat VALUES (true);", db="managed")
            print("Watch claim COMMIT stalled before the next renewal")
            yield
            # Client disappearance cannot release a server-side fence.
            assert type(generation) is int and generation > 0
            cluster.admin(f"""
                DO $$ BEGIN
                  PERFORM FROM public.pool_leases WHERE pool='proof' AND generation={generation}
                    FOR UPDATE NOWAIT;
                  RAISE EXCEPTION 'Lease unexpectedly unlocked';
                EXCEPTION WHEN lock_not_available THEN NULL; END $$;
            """, db="managed")
            print("Original generation still locked after Watch exited")
        finally:
            signal.pidfd_send_signal(fd, signal.SIGCONT)
    finally:
        os.close(fd)
    cluster.admin("""
        BEGIN;
        SET LOCAL lock_timeout = '15s';
        ALTER TABLE public.pool_leases DISABLE ROW LEVEL SECURITY;
        DROP POLICY test_heartbeat ON public.pool_leases;
        DROP TABLE public.refuse_heartbeat;
        DROP TRIGGER hold_notice ON pool_watch.watch_outbox;
        DROP FUNCTION public.hold_notice();
        COMMIT;
    """, db="managed")
