"""The complete vocabulary accepted on the private host observer channel."""

from managed.signals import FAULT_CODES, MAX_SAFE_INTEGER as MAX_COUNT

SERVICES = frozenset("engine proxy pools access ledger watch".split())
STAGES = SERVICES | set("preflight grants readiness serving detection drain inspect cleanup wait database".split())
FAILURE_CAUSES = frozenset("""
    host_not_empty host_state_unverified input_parent_invalid task_parent_invalid task_not_fresh input_file_invalid pool_invalid
    vault_key_invalid access_config_invalid watch_config_invalid database_target_invalid
    sampling_input_invalid symlink_parent report_zone_invalid compose_config_failed
    bind_layout_invalid service_layout_invalid project_not_empty audit_check_failed
    watch_scope_failed sampler_grant_failed service_start_failed service_exited service_restarted
    service_state_unverified dependency_missing proxy_socket_unverified proxy_liveness_failed
    sockets_unverified unexpected_access generation_unverified generation_changed grant_failed
    registration_missing unexpected_registration readiness_lost readiness_failed startup_timeout stop_unverified
    cleanup_failed retired_directory_remaining command_timeout command_failed startup_interrupted
    readiness_grace_expired database_grace_expired
""".split())

PROXY_EXITS = {
    90: "proxy_keys_invalid", 91: "proxy_accounts_unreadable", 92: "proxy_accounts_invalid",
    93: "proxy_entry_invalid", 94: "proxy_models_invalid", 95: "proxy_listen_failed",
}
WRITER_EXITS = {
    0: "writer_clean", 70: "writer_config_refused", 71: "writer_files_refused",
    72: "writer_identity_refused", 73: "writer_database_refused", 74: "writer_lease_refused",
    75: "writer_schema_refused", 76: "writer_recovery_refused", 77: "writer_listener_refused",
    78: "writer_database_config_refused", 81: "writer_fault", 82: "freshness_expired",
    83: "shutdown_timeout", 84: "task_stop_requested", 130: "forced_stop",
}
# Foreground diagnostics only. Keep the persisted v1 history readable on rollback.
ACCESS_EXITS = {
    100: "configuration_refused", 101: "database_unavailable", 102: "lease_refused",
    103: "directory_initialization_failed", 104: "api_port_in_use", 105: "scim_port_in_use",
    106: "listen_failed",
}
SERVICE_EXITS = {"pools": WRITER_EXITS, "proxy": PROXY_EXITS, "access": ACCESS_EXITS}
EXIT_LINES = frozenset(
    f"Managed service exit {service} {reason}"
    for service in SERVICES
    for reason in (*SERVICE_EXITS.get(service, {}).values(), "unexpected_stop", "unclassified_exit", "oom")
)
TRIGGERS = (FAULT_CODES - {"lease_lost", "writer_defect"}) | {
    "own_expired", "database_grace_expired", "freshness_deadline_declared",
}
PROBES = {"lease_wait", "database_unavailable", "lock_busy"}
RESTART = {
    "restart_waiting": TRIGGERS | PROBES,
    "restart_starting": TRIGGERS,
    "restart_recovered": TRIGGERS,
    "restart_blocked": set("""
        competitor lease_inconsistent shutdown_unverified forced_stop shutdown_timeout
        reconciliation_required startup_refused config_refused schema_refused recovery_refused
        inputs_changed oom dependency_failed unclassified_exit evidence_missing cleanup_failed
        supervisor_stopped_writer task_storage_full task_storage_failed
    """.split()),
    "restart_exhausted": {"attempt_limit", "database_timeout", "lease_timeout", "startup_timeout"},
}
CAUSES = {
    "stage": {"checking", "starting", "task_ready", "draining", "cleaning_up"},
    "failure": FAILURE_CAUSES,
    "proxy_exit": set(PROXY_EXITS.values()),
    "writer_exit": set(WRITER_EXITS.values()) | {"oom", "unclassified_exit"},
    "terminal": {"task_stopped", "task_blocked"},
    **RESTART,
}
EXTRA = {
    "writer_exit": {"firstFault", "writerStopRequested", "writerSequence"},
    "restart_waiting": {"probeCount", "delayMs", "remainingMs"},
    "restart_starting": {"expectedGeneration", "remainingMs"},
    "restart_recovered": {"elapsedMs"},
    "restart_blocked": {"holdKind"},
    "restart_exhausted": {"lastProbeCause", "elapsedMs"},
}
COUNTERS = {"runSequence", "launchOrdinal", "launches", "limit", "recovered"}
COMMON = COUNTERS | set("""
    version eventSequence at state cause stage service generation priorGeneration
    exitCode trigger needsPerson
""".split())
SNAPSHOT = COUNTERS | set("""
    version source startedAt checkedAt sequence generation lifecycle stopRequested publicationFailed
    eventSequence history rows
""".split())
MAX_HISTORY = 64  # Separate reservations for task events and restart decisions.
CLOSING_HISTORY = 8  # Of the task events. Short closings share these and push out only each other.

# Keep the previous reader's v1 vocabulary on disk. These combinations are
# specific to socket volume cleanup. Only the checker adds the explanation.
VOLUME_CLEANUP = {
    "host_not_empty": ("volume_attached", "A task socket volume is still attached. Check running and stopped containers."),
    "command_failed": ("volume_removal_failed", "Socket volume removal failed. Check Docker and the remaining task volumes."),
    "host_state_unverified": ("volume_inspection_unavailable", "Cannot verify socket volumes. Restore Docker access and check attachments."),
}


# Reserved v1 combinations keep the same history readable after rollback.
# The pool waits, closed, for what the writer found away outside it.
OUTSIDE = {
    "office_route": ("stage", "checking", "serving", "proxy"),
    "address_check": ("stage", "checking", "serving", "engine"),
    "secret_store": ("stage", "checking", "serving", "pools"),
}
# The same wait, for usage records that a person has to repair. No start records these combinations.
RECORDS = {
    "usage_record": ("stage", "checking", "serving", "ledger"),
    "usage_quarter": ("stage", "checking", "detection", "ledger"),
    "usage_database": ("stage", "checking", "database", "ledger"),
}
WAITS = {**OUTSIDE, **RECORDS}
# Which worker was not registered. The engine's own ones are no services, which an earlier
# reader would refuse, so a stage stands for each.
ENGINE_WORKERS = {"state": "database", "cron": "wait", "secrets": "grants", "tailscale": "proxy",
                  "events": "detection", "secret store": "inspect"}
MISSING = {("failure", "registration_missing", *key): name for key, name in (
    *(((stage, "engine"), name) for name, stage in ENGINE_WORKERS.items()),
    *((("serving", name), name) for name in ("pools", "access", "ledger", "watch")),
)}
# Which look closed a serving pool, usually for seconds, in the order of the looks. No final failure is
# recorded with these combinations, so such a row never passes for the reason why a pool ended.
CLOSINGS = {("failure", *key): text for key, text in {
    ("command_timeout", "inspect", None): "Docker took too long to describe the containers.",
    ("command_timeout", "detection", "engine"): "The engine took too long to list the registered workers.",
    ("readiness_lost", "detection", "pools"): "Pools said that it was not ready.",
    ("command_timeout", "detection", "pools"): "Pools took too long to say whether it was ready.",
    ("readiness_lost", "detection", "ledger"): "Ledger said that it was unavailable.",
    ("command_timeout", "detection", "ledger"): "Ledger took too long to say whether it was ready.",
    ("readiness_lost", "detection", "access"): "Access said that it was not ready.",
    ("command_timeout", "detection", "access"): "Access took too long to say whether it was ready.",
    ("generation_unverified", "detection", None): "The database could not be used, or the lease could not be read.",
    ("command_timeout", "database", None): "The check of the lease took too long.",
}.items()}
MIGRATION_INTENT = ("stage", "checking", "engine", "engine")
MIGRATION_DONE = ("stage", "checking", "inspect", "engine")
TRACE_EVENTS = {
    ("stage", "checking", "preflight", "engine"):
        ("trace_archive_present", "Previous trace archive retained at data/observability/traces. Review it offline."),
    MIGRATION_DONE:
        ("trace_policy_migrated", "Applied the engine trace policy during upgrade."),
    ("failure", "input_file_invalid", "preflight", "engine"):
        ("trace_policy_invalid", "Cannot verify the stored trace policy. Reconcile the stopped host."),
    ("failure", "readiness_failed", "readiness", "engine"):
        ("trace_policy_unconfirmed", "Cannot confirm the running trace policy. Reconcile the stopped host."),
}


def missing_worker(name):
    """The stage and service that stand for a missing worker. The secret store's is named after its product."""
    return ("serving", name) if name in SERVICES else (
        ENGINE_WORKERS.get(name, ENGINE_WORKERS["secret store"]), "engine")


def require(valid):
    if not valid:
        raise ValueError


def integer(value, minimum=0, maximum=MAX_COUNT):
    require(type(value) is int and minimum <= value <= maximum)


def counters(value):
    integer(value["version"], 1, 1)
    integer(value["runSequence"], 1)
    integer(value["launchOrdinal"])
    integer(value["limit"], 3, 3)
    integer(value["launches"], 0, min(3, value["launchOrdinal"]))
    integer(value["recovered"])
    if value["generation"] is not None:
        integer(value["generation"], 1)


def transition(row):
    require(type(row) is dict)
    state = row.get("state")
    require(type(state) is str and state in CAUSES and row.keys() == COMMON | EXTRA.get(state, set()))
    counters(row)
    integer(row["at"], 1)
    integer(row["eventSequence"], 1)
    cause, stage, service = row["cause"], row["stage"], row["service"]
    require(type(cause) is str and cause in CAUSES[state])
    require(type(stage) is str and stage in STAGES)
    require(service is None or (type(service) is str and service in SERVICES))
    require(row["needsPerson"] is (state in {"restart_blocked", "restart_exhausted"}
                                   or cause == "task_blocked"))
    code = row["exitCode"]
    if code is not None:
        integer(code, 0, 255)
        require(state in ("writer_exit", "proxy_exit") or state in RESTART)
    if state == "proxy_exit":
        require(service == "proxy" and stage == "inspect" and PROXY_EXITS.get(code) == cause)
    if state == "writer_exit":
        require(service == "pools" and code is not None and stage == "inspect")
        require(cause == "oom" or cause == WRITER_EXITS.get(code, "unclassified_exit"))
        fault, requested = row["firstFault"], row["writerStopRequested"]
        if row["writerSequence"] is None:
            require(fault is None and requested is None)
        else:
            integer(row["writerSequence"], 1)
            require(cause != "oom" and row["generation"] is not None and type(requested) is bool)
            require(fault is None or (type(fault) is str and fault in FAULT_CODES))
            require(fault is not None or requested)
    if state == "stage" and cause == "task_ready":
        require(stage == "serving" and row["generation"] is not None)
    if cause == "retired_directory_remaining":
        require(stage == "cleanup")
    if state == "terminal":
        require(stage == "cleanup")
    trigger = row["trigger"]
    prior = row["priorGeneration"]
    if state not in RESTART:
        require(trigger is None and prior is None)
        return
    if prior is not None:
        integer(prior, 1)
    require(trigger is None or (type(trigger) is str and trigger in TRIGGERS))
    if cause in TRIGGERS:
        require(trigger == cause)
    for name in EXTRA[state] - {"lastProbeCause", "holdKind"}:
        integer(row[name], int(name == "expectedGeneration"))
    if state in ("restart_recovered", "restart_starting"):
        number = row["generation" if state == "restart_recovered" else "expectedGeneration"]
        require(number is not None and (prior is None or number > prior))
    if state == "restart_exhausted":
        probe = row["lastProbeCause"]
        require(probe is None or (type(probe) is str and probe in PROBES))
    if state == "restart_blocked":
        require(row["holdKind"] in (None, "vault", "grant", "delivery", "storage"))
        if cause in ("task_storage_full", "task_storage_failed"):
            require(stage == "preflight")
        if cause == "supervisor_stopped_writer":
            require(trigger == "database_grace_expired" and stage == "drain" and row["holdKind"] is None)


def validate(snapshot):
    """Check both outgoing and incoming data. No field may carry arbitrary text."""
    require(type(snapshot) is dict and snapshot.keys() == SNAPSHOT and snapshot["source"] == "host")
    counters(snapshot)
    integer(snapshot["sequence"], 1)
    integer(snapshot["startedAt"], 1)
    integer(snapshot["checkedAt"], snapshot["startedAt"])
    integer(snapshot["eventSequence"], 1)
    require(type(snapshot["stopRequested"]) is bool and type(snapshot["publicationFailed"]) is bool)
    history = snapshot["history"]
    require(type(history) is list and 1 <= len(history) <= 2 * MAX_HISTORY)
    previous, at, ordinal = 0, snapshot["startedAt"], 0
    seen = {}
    for row in history:
        transition(row)
        require(previous < row["eventSequence"] and row["runSequence"] == snapshot["runSequence"])
        require(at <= row["at"] <= snapshot["checkedAt"] and ordinal <= row["launchOrdinal"])
        previous, at, ordinal = row["eventSequence"], row["at"], row["launchOrdinal"]
        require(row["state"] != "terminal" or row is history[-1])
        seen[row["state"]] = seen.get(row["state"], 0) + 1
    for group in (RESTART.keys(), CAUSES.keys() - RESTART.keys()):
        require(sum(seen.get(key, 0) for key in group) <= MAX_HISTORY)
    final = history[-1]
    require(all(snapshot[key] == final[key] for key in COUNTERS | {"eventSequence", "generation"}))
    expected = {"task_stopped": "stopped", "task_blocked": "blocked"}.get(final["cause"], "active")
    require(snapshot["lifecycle"] == expected)
    rows = snapshot["rows"]
    require(type(rows) is list and len(rows) <= len(CAUSES))
    counts = {}
    for row in rows:
        require(type(row) is dict and row.keys() == {"code", "count", "lastAt", "current"})
        code = row["code"]
        require(type(code) is str and code in CAUSES and code not in counts)
        integer(row["count"], max(1, seen.get(code, 0)))
        integer(row["lastAt"], snapshot["startedAt"], at)
        require(row["current"] is (code == final["state"]))
        counts[code] = row["count"]
    require(seen.keys() <= counts.keys() and sum(counts.values()) == previous)
    return snapshot
