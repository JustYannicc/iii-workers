"""Check both trace readers, the old archive and the signed Events receipt independently."""
from contextlib import closing
import json
import re
import shutil
import sqlite3
import tempfile
from pathlib import Path
import time

from build import run
import observe


def call(engine, function, data, port=39869):
    return json.loads(run("docker", "exec", engine, "iii", "--no-update-check", "call", function,
                          "--json", json.dumps(data), "--engine", f"ws://127.0.0.1:{port}",
                          "--no-follow", timeout=15))


def archive(host):
    # Inspect a copy including the last WAL. SQLite may checkpoint it or
    # create a shared-memory file even during an otherwise read-only check.
    db = host / "engine/data/observability/traces/traces.sqlite3"
    if not db.exists():
        assert not any(db.parent.glob("traces.sqlite3*"))
        return None
    assert not db.is_symlink() and db.is_file()
    with tempfile.TemporaryDirectory() as private:
        for source in db.parent.glob("traces.sqlite3*"):
            assert source.is_file() and not source.is_symlink()
            shutil.copyfile(source, Path(private) / source.name)
        with closing(sqlite3.connect(Path(private) / db.name)) as conn:
            count, newest = conn.execute("SELECT count(*), max(start_time_ns) FROM spans").fetchone()
    assert count > 0 and newest > 0
    files = sorted((p.name, p.stat().st_ino, p.stat().st_size, p.stat().st_mtime_ns)
                   for p in db.parent.glob("traces.sqlite3*"))
    return count, newest, files


def receipt(cluster, engine):
    # The packaged writer signs this disposable row and only retires it
    # after a matching search receipt. An engine log ack alone cannot pass.
    delivery = cluster.admin("""INSERT INTO public.events_admin_outbox(operation,outcome)
        VALUES('model.enable','failed') RETURNING delivery""", db="managed").decode().strip()
    assert re.fullmatch("[a-f0-9-]{36}", delivery)
    until = time.monotonic() + 24
    while time.monotonic() < until:
        pending = cluster.admin(f"SELECT count(*) FROM public.events_admin_outbox WHERE delivery='{delivery}'",
                                db="managed").strip()
        if pending == b"0":
            result = call(engine, "events::search", {"where": [{"field": "delivery", "equals": delivery}], "limit": 1})
            event, = result["events"]
            assert event["event"]["delivery"] == delivery and event["event"]["operation"] == "model.enable"
            assert event["event"]["outcome"] == "failed"
            return
        time.sleep(0.5)
    raise TimeoutError("No signed Events receipt")


def configuration(engine, off):
    response = call(engine, "configuration::get", {"id": "iii-observability"})
    assert response["id"] == "iii-observability"
    value = response["value"]
    assert value["enabled"] is True and value["exporter"] == "memory" and "sampling" not in value
    assert type(value["sampling_ratio"]) in (int, float) and value["sampling_ratio"] == (0 if off else 1)
    assert value["trace_storage"]["enabled"] is (not off)
    if off:
        assert value["live_spans"] is False
    assert value["logs_enabled"] is True and value["logs_exporter"] == "memory"
    assert type(value["logs_sampling_ratio"]) in (int, float) and value["logs_sampling_ratio"] == 1
    assert value["logs_max_count"] == 1000 and value["logs_retention_seconds"] == 3600
    assert value["metrics_enabled"] is True and value["metrics_exporter"] == "memory"
    assert value["metrics_max_count"] == 10000 and value["metrics_retention_seconds"] == 3600
    sampling = call(engine, "engine::sampling::rules", {})
    rates = sampling["traces"]
    assert type(rates["default_ratio"]) in (int, float) and rates["default_ratio"] == (0 if off else 1)
    assert rates["rules"] == [] and rates["parent_based"] is True
    assert type(sampling["logs"]["sampling_ratio"]) in (int, float) and sampling["logs"]["sampling_ratio"] == 1
    health = call(engine, "engine::health::check", {})
    assert health["status"] == "healthy"
    components = health["components"]
    assert all(components[name]["status"] == "healthy" for name in ("otel", "logs", "metrics", "spans"))
    assert components["otel"]["details"]["enabled"] is True
    assert components["logs"]["details"]["stored_logs"] > 0
    spans = components["spans"]["details"]
    assert spans["archive"]["archive"] == ("disabled" if off else "healthy")
    if off:
        assert spans["stored_spans"] == 0 and spans["dirty_backlog_spans"] == 0


def readers(engine, off, since):
    for port in (39869, 39874):
        for method, key in (("spans", "spans"), ("list", "traces")):
            query = {"include_internal": True, "search_all_spans": True, "limit": 100}
            if not off:
                query.update(start_time=since)
                if method == "spans":
                    query["name"] = "execute pools::status"
            result = call(engine, "engine::traces::" + method, query, port)
            storage = result["storage"]
            assert storage["last_error"] is None and storage["known_dropped_spans"] == 0
            assert type(result["total"]) is int and isinstance(result[key], list)
            if off:
                assert storage["archive"] == "disabled" and storage["completeness"] == "complete"
                assert result["total"] == 0 and result[key] == []
            else:
                assert storage["archive"] == "healthy" and result["total"] > 0 and result[key]
                if method == "spans":
                    assert any(row["name"] == "execute pools::status" and row["status"] == "ok"
                               for row in result[key])


def verify(project, cluster, host, reader, *, declared, baseline=None, legacy_upgrade=False, ordinal=0,
           stock=False):
    engine = observe.processes(project)["engine"]["Id"]
    configuration(engine, not stock)
    since = time.time_ns() // 1_000_000
    observe.verify_tracking(engine)
    receipt(cluster, engine)
    # The receipt requires another outbox claim at least five seconds
    # later, well past the SDK's 100 ms batch interval. Repeat after
    # independent fresh status traffic and another acknowledged delivery.
    readers(engine, not stock, since)
    if not stock:
        assert archive(host) == baseline
    observe.verify_tracking(engine)
    receipt(cluster, engine)
    readers(engine, not stock, since)
    if not stock:
        assert archive(host) == baseline
    if declared:
        events = [row.get("traceCause") for row in reader._read()["history"]
                  if row["launchOrdinal"] == ordinal and "traceCause" in row]
        assert events.count("trace_archive_present") == int(baseline is not None)
        assert events.count("trace_policy_migrated") == int(legacy_upgrade)
        assert "trace_policy_migration_pending" not in events
    print("Both managers confirmed", "stored status spans" if stock else "empty traces",
          "and two signed Events receipts at launch", ordinal)
