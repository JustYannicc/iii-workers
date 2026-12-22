"""Read the hosted rehearsal's engine only. Never print span values."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import time

import importlib
from typing import Any

observe = importlib.import_module("observe")

PROFILE = Path(__file__).with_name("profile").read_text()
OUTPUT = Path.cwd() / "build/observations"
CERT = Path.cwd() / "examples/pool-runtime/trace-proof/recipient.pem"
ENTRY = "iii-observability"
QUERY = {"include_internal": True, "search_all_spans": True, "include_events": True,
         "sort_order": "desc", "limit": 500}
MARKERS = {"prompt": "promptprobeone", "output": "resp_outputprobeone", "person": "proof-member",
           "provider": "providerprobeone", "refused": "refusalprobeone",
           "account": "slotprobe", "invalidKey": "memberkeyprobeone", "caller": "callerprobeone",
           "failure": "errorprobeone", "model": "gpt-5", "cli": "iii-cli:call", "deniedPrompt": "promptprobetwo",
           "declared": "invalid_range", "payload": "iii.payload.json", "proof": "admin.proof"}


def configure(host, mode):
    path = host / "engine/config/iii-observability.yaml"
    doc: dict[str, Any]
    if path.exists():
        doc = json.loads(subprocess.check_output(
            ["/usr/bin/python3", "-I", "-c", "import json,sys,yaml;print(json.dumps(yaml.safe_load(sys.stdin)))"],
            input=path.read_bytes(), stderr=subprocess.DEVNULL))
    else:
        doc = {"id": ENTRY, "name": "Observability", "description": "Synthetic measurement",
               "value": {"enabled": True, "service_name": "iii", "service_version": "0.28.0",
                         "exporter": "memory", "metrics_enabled": True, "metrics_exporter": "memory",
                         "metrics_retention_seconds": 3600, "metrics_max_count": 10000,
                         "logs_enabled": True, "logs_exporter": "memory", "logs_sampling_ratio": 1.0,
                         "logs_max_count": 1000, "logs_retention_seconds": 3600, "logs_console_output": True}}
    assert doc["id"] == ENTRY and not doc["value"].get("sampling")
    enabled = mode == "bounded"
    doc["value"].update(sampling_ratio=1.0 if enabled else 0.0, live_spans=False, memory_max_spans=1000,
                        trace_storage={"enabled": enabled, "retention_seconds": 300,
                                       "memory_max_bytes": 16777216, "max_disk_bytes": 67108864,
                                       "pending_max_age_seconds": 60})
    temp = path.with_suffix(".new")
    temp.write_text(json.dumps(doc))
    temp.chmod(0o600)
    os.chown(temp, 10001, -1)
    temp.replace(path)


def seed(host):
    if PROFILE != "stock":
        configure(host, PROFILE)


def transition(host):
    if PROFILE == "bounded":
        # Preserve the old archive, change only the stopped fixture's trace settings.
        assert (host / "engine/config/iii-observability.yaml").is_file()
        configure(host, "off")


def call(engine, function, data=None, port=39869):
    result = subprocess.run(["docker", "exec", engine, "iii", "--no-update-check", "call", function,
                             "--json", json.dumps(data or {}), "--engine", f"ws://127.0.0.1:{port}",
                             "--no-follow"], capture_output=True, timeout=25)
    if result.returncode:
        print("Call failed", function, result.returncode)
        raise RuntimeError
    return json.loads(result.stdout)


def memory(pid):
    cgroup = Path("/sys/fs/cgroup") / Path(f"/proc/{pid}/cgroup").read_text().strip().split("::")[1].lstrip("/")
    result: dict[str, Any] = {key: (cgroup / key).read_text().strip() for key in ("memory.current", "memory.peak", "memory.max")
              if (cgroup / key).is_file()}
    result.update({k: int(v) for k, v in (line.split() for line in (cgroup / "memory.stat").read_text().splitlines())
                   if k in ("anon", "file", "shmem", "kernel")})
    processes = []
    for proc in (cgroup / "cgroup.procs").read_text().split():
        try:
            status = Path(f"/proc/{proc}/status").read_text()
            processes.append({k: v.strip() for k, v in (row.split(":", 1) for row in status.splitlines())
                              if k in ("Name", "VmRSS", "VmHWM", "RssAnon", "Pid", "PPid")})
        except FileNotFoundError:
            continue
    return {**result, "processes": processes}


def disk(data):
    root = data / "observability/traces"
    files = {}
    if root.exists():
        for path in [data, root.parent, root, *root.iterdir()]:
            meta = path.stat()
            files[str(path.relative_to(data))] = [meta.st_uid, oct(stat.S_IMODE(meta.st_mode)),
                                                  meta.st_ino, meta.st_size]
    db = root / "traces.sqlite3"
    if db.is_file():
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
            files["rows"] = conn.execute("SELECT count(*), min(start_time_ns), max(start_time_ns) FROM spans").fetchone()
    return files


def receipt(cluster, engine):
    # Send through the packaged writer. Only a verified search receipt retires this row.
    delivery = cluster.admin("""INSERT INTO public.events_admin_outbox(operation,outcome)
        VALUES('model.enable','failed') RETURNING delivery""", db="managed").decode().strip()
    assert re.fullmatch("[a-f0-9-]{36}", delivery)
    end = time.monotonic() + 24
    while time.monotonic() < end:
        result = cluster.admin(f"SELECT count(*) FROM public.events_admin_outbox WHERE delivery='{delivery}'",
                               db="managed").strip()
        if result == b"0":
            found = call(engine, "events::search", {"where": [{"field": "delivery", "equals": delivery}], "limit": 1})
            event = found["events"][0]["event"]
            return event["delivery"] == delivery and event["operation"] == "model.enable" and event["outcome"] == "failed"
        time.sleep(0.5)
    return False


def fields(value, prefix="span"):
    if isinstance(value, dict):
        for name, item in value.items():
            yield from fields(item, prefix + "." + name)
    elif isinstance(value, list):
        for item in value:
            if prefix.endswith(".attributes") and isinstance(item, list) and len(item) == 2:
                yield from fields(item[0], prefix + ".key")
                yield from fields(item[1], prefix + ".value")
            else:
                yield from fields(item, prefix + "[]")
    else:
        yield prefix, type(value).__name__, str(value).encode()


def markers(rows, report):
    summary = {}
    for path, kind, value in fields(rows):
        key = path + "/" + kind
        size = len(value)
        record = summary.setdefault(key, [size, size, 0, set()])
        record[0], record[1] = min(record[0], size), max(record[1], size)
        record[2] += 1
        for label, marker in MARKERS.items():
            if marker.encode() in value:
                record[3].add(label)
        if report and any(hashlib.sha256(token).hexdigest() == report["digest"] for token in
                          re.findall(rb"(?=([A-Za-z0-9_-]{43}))", value)):
            record[3].add("issuedKey")
    labels = [*MARKERS, "issuedKey"]
    print("Field type minBytes maxBytes count, marker bits", *labels, "issuedKey checked", bool(report))
    for key, (low, high, count, matches) in sorted(summary.items()):
        # Only fixed serialization keys, never arbitrary attribute names or values.
        if set(re.findall("[a-z_]+", key.split("/")[0])) <= set(
                "span trace_id span_id parent_span_id name start_time_unix_nano end_time_unix_nano status "
                "status_description attributes service_name events links instrumentation_scope_name "
                "instrumentation_scope_version flags trace_state pending trace_tags key value timestamp_unix_nano".split()):
            print(key, low, high, count, "".join("1" if label in matches else "0" for label in labels))


def save(phase, record):
    path = OUTPUT / (phase + ".cms")
    subprocess.run(["openssl", "cms", "-encrypt", "-binary", "-aes-256-cbc", "-outform", "DER",
                    "-out", path, CERT], input=gzip.compress(json.dumps(record).encode()), check=True,
                   capture_output=True)
    path.chmod(0o644)


def exercise(project, phase, cluster, routes):
    row = observe.processes(project)["engine"]
    engine, pid = row["Id"], row["State"]["Pid"]
    mounts = {m["Destination"]: Path(m["Source"]) for m in row["Mounts"]}
    data = mounts["/opt/pool/project/data"]
    record: dict[str, Any] = {"phase": phase, "profile": PROFILE, "image": row["Image"], "memory": [memory(pid)],
              "before": disk(data), "start": time.time_ns()}
    try:
        config = call(engine, "configuration::get", {"id": ENTRY})["value"]
        record["config"] = config
        record["registered"] = [r.get("name") for r in call(engine, "engine::workers::list")["workers"]]
        record["startView"] = call(engine, "engine::traces::spans", {**QUERY, "limit": 3})
        anchor = OUTPUT / "prior.json"
        if phase != "grace" and anchor.exists():
            prior = json.loads(anchor.read_bytes())
            old = call(engine, "engine::traces::spans", {**QUERY, "trace_id": prior["trace_id"]})
            record["priorVisible"] = any(s["span_id"] == prior["span_id"] for s in old["spans"])
            print("Original span visible", record["priorVisible"])
        record["beforeEvents"] = call(engine, "events::status")
        report = routes() if routes else None
        record["routes"] = report
        if report:
            for name in ("turn", "refusal"):
                marker = mounts["/run/pool/state"] / ("observed-" + name)
                record[name] = marker.exists() and marker.stat().st_mtime_ns >= record["start"]
            print("Reached synthetic provider", record["turn"], "refusal sent", record["refusal"],
                  "refusal HTTP", report["provider"])
            print("Synthetic model HTTP", report["modelStatus"], "completed", report["completed"],
                  "denied HTTP", report["rejected"], "admin passed")
        record["failedAt"] = time.time_ns()
        result = subprocess.run(["docker", "exec", engine, "node",
                                 "/opt/pool/project/workers/proof-vault/dist/index.js", "--probe-call"],
                                capture_output=True, timeout=30)
        record["callerExit"] = result.returncode
        print("Synthetic caller exit", result.returncode)
        record["receipt"] = receipt(cluster, engine)
        record["afterEvents"] = call(engine, "events::status")
        observe.verify_tracking(engine)
        record["memory"].append(memory(pid))
        record["end"] = time.time_ns()
        record["detail"] = call(engine, "engine::traces::spans",
                                {**QUERY, "start_time": record["start"] // 1000000, "limit": 2000})
        record["summary"] = call(engine, "engine::traces::list", {"include_internal": True, "limit": 5})
        record["secondManager"] = call(engine, "engine::traces::spans", {**QUERY, "limit": 5}, 39874)
        final = call(engine, "engine::traces::spans", QUERY)
        record["final"] = final
        record["after"] = disk(data)
        if phase == "initial":
            for s in record["detail"]["spans"]:
                if not s.get("pending") and "access::enrollment::daily" in json.dumps(s):
                    anchor.write_text(json.dumps({k: s[k] for k in ("span_id", "trace_id")}))
                    break
        record["memory"].append(memory(pid))
        print(PROFILE, phase, "archive", final["storage"]["archive"], "spans", final["total"],
              "interval", record["detail"]["total"], "events receipt", record["receipt"],
              "container bytes", [m["memory.current"] for m in record["memory"]])
        markers(record["detail"]["spans"], report)
    finally:
        save(phase, record)
