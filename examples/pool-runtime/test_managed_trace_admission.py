"""Admission depends on live status as well as iii's registered configuration."""
from copy import deepcopy
import unittest

from managed import trace_admission, trace_policy


def reads():
    storage = {"archive": "disabled", "completeness": "complete", "last_error": None, "known_dropped_spans": 0}
    return {
        "configuration::get": {"id": trace_policy.ENTRY, "value": deepcopy(trace_policy.DEFAULTS)},
        "engine::sampling::rules": {
            "traces": {"default_ratio": 0, "rules": [], "parent_based": True},
            "logs": {"sampling_ratio": 1.0},
        },
        "engine::health::check": {"status": "healthy", "components": {
            "otel": {"status": "healthy", "details": {"enabled": True, "exporter": "Some(Memory)"}},
            "metrics": {"status": "healthy", "details": {"stored_metrics": 5}},
            "logs": {"status": "healthy", "details": {"stored_logs": 3}},
            "spans": {"status": "healthy", "details": {"stored_spans": 0, "archive": dict(storage)}},
        }},
        "engine::traces::spans": {"storage": storage, "total": 0, "spans": []},
    }


def confirmed(results):
    return trace_admission.effective(lambda function, *_: results[function], trace_policy.DEFAULTS)


class TraceAdmission(unittest.TestCase):
    def test_all_reads_required(self):
        self.assertTrue(confirmed(reads()))
        for function in reads():
            with self.subTest(function=function):
                self.assertFalse(confirmed({**reads(), function: {}}))

    def test_registered_value_must_match_the_prepared_entry(self):
        for invalid in ({"sampling": {"default": 1}}, {"live_spans": True}, {"sampling_ratio": False},
                        {"logs_sampling_ratio": True}, {"logs_enabled": 1}, {"metrics_exporter": "otlp"},
                        {"trace_storage": {"enabled": 0}}, {"enabled": False}, {"logs_exporter": "both"},
                        {"logs_max_count": 2}, {"metrics_retention_seconds": 60}, {"service_name": "other"}):
            results = reads()
            results["configuration::get"]["value"].update(invalid)
            with self.subTest(invalid=invalid):
                self.assertFalse(confirmed(results))

    def test_registered_configuration_cannot_mask_a_different_live_sampler(self):
        for target, update in (("traces", {"default_ratio": 1}), ("traces", {"default_ratio": False}),
                               ("traces", {"rules": [{"operation": "test", "rate": 1}]}),
                               ("traces", {"parent_based": False}), ("logs", {"sampling_ratio": 0.99}),
                               ("logs", {"sampling_ratio": True})):
            results = reads()
            results["engine::sampling::rules"][target].update(update)
            with self.subTest(target=target, update=update):
                self.assertFalse(confirmed(results))

    def test_disabled_stores_and_active_archive_prevent_admission(self):
        for target in ("logs", "metrics", "spans", "otel"):
            results = reads()
            results["engine::health::check"]["components"][target]["status"] = "disabled"
            self.assertFalse(confirmed(results))
        results = reads()
        results["engine::health::check"]["components"]["spans"]["details"]["archive"]["archive"] = "healthy"
        self.assertFalse(confirmed(results))

    def test_wrong_types_and_unavailable_reads_do_not_prove_zero(self):
        empty = reads()["engine::traces::spans"]
        for result in ({}, {**empty, "total": False}, {**empty, "total": 1}, {**empty, "spans": [{}]},
                       {**empty, "storage": {**empty["storage"], "archive": "degraded"}},
                       {**empty, "storage": {**empty["storage"], "known_dropped_spans": False}}):
            self.assertFalse(confirmed({**reads(), "engine::traces::spans": result}))
