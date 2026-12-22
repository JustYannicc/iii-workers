"""Require agreement between the file prepared for this launch and iii's own live reads."""
import json

from managed.trace_policy import ENTRY, matches, ratio


def same_value(left, right):
    # JSON numbers can round-trip as 0 or 0.0. Booleans must never compare as numbers.
    if type(right) is dict:
        return (type(left) is dict and left.keys() == right.keys()
                and all(same_value(left[key], value) for key, value in right.items()))
    if type(right) is list:
        return (type(left) is list and len(left) == len(right)
                and all(same_value(a, b) for a, b in zip(left, right)))
    if type(right) in (int, float):
        return ratio(left, right)
    return type(left) is type(right) and left == right


def detached(storage):
    return (type(storage) is dict and storage.get("archive") == "disabled"
            and storage.get("completeness") == "complete" and "last_error" in storage
            and storage["last_error"] is None and type(storage.get("known_dropped_spans")) is int
            and storage["known_dropped_spans"] == 0)


def healthy(response):
    components = response.get("components")
    if response.get("status") != "healthy" or type(components) is not dict:
        return False
    for name in ("otel", "logs", "metrics", "spans"):
        part = components.get(name)
        if type(part) is not dict or part.get("status") != "healthy" or type(part.get("details")) is not dict:
            return False
        details = part["details"]
        if name == "otel":
            if details.get("enabled") is not True or details.get("exporter") != "Some(Memory)":
                return False
        else:
            count = details.get("stored_" + name)
            if type(count) is not int or count < 0:
                return False
            if name == "spans" and (count or not detached(details.get("archive"))):
                return False
    return True


def effective(call, expected):
    # iii 0.28 exposes live_spans and logs_exporter only on the configuration entry.
    response = call("configuration::get", "--json", json.dumps({"id": ENTRY}))
    if (response.get("id") != ENTRY or not matches(response.get("value"))
            or not same_value(response["value"], expected)):
        return False
    sampling = call("engine::sampling::rules", "--json", "{}")
    traces, logs = sampling.get("traces"), sampling.get("logs")
    if (type(traces) is not dict or type(logs) is not dict or not ratio(traces.get("default_ratio"), 0)
            or traces.get("rules") != [] or traces.get("parent_based") is not True
            or not ratio(logs.get("sampling_ratio"), 1)):
        return False
    if not healthy(call("engine::health::check", "--json", "{}")):
        return False
    result = call("engine::traces::spans", "--json", json.dumps(
        {"limit": 1, "include_internal": True, "search_all_spans": True}))
    return (type(result.get("total")) is int and result["total"] == 0
            and result.get("spans") == [] and detached(result.get("storage")))
