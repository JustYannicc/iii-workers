"""Gives INT-078 a realistic task and lets it write the model's raw requests to requests.json. Run in the checkout."""
import re
p = "harness/tests/integration/src/scenarios/stopped_child_notifies_parent.rs"
s = open(p).read()
def r(a, b, n=None):
    global s
    assert s.count(a) >= 1 and (n is None or s.count(a) == n), (s.count(a), a)
    s = s.replace(a, b)
r('"Ask the reader for the number."', '"The test login_rejects_an_empty_password fails since this morning. Let a sub-agent fix it, and tell me when it is done."', 1)
r('"Reply with the number 42."', '"Find out why the test login_rejects_an_empty_password in the login module fails, fix the cause and run the test until it passes. Say what was wrong."', 1)
r('"spawned the reader"', '"I started a sub-agent for the failing test. I will tell you when it is done."')
r('Reader', 'Test fixer')
r('    .verify(|run| {\n', '    .verify(|run| {\n        std::fs::write(std::env::var("CAPTURE_TO")?, serde_json::to_string_pretty(&run.step_zero_requests())?)?;\n', 1)
open(p, "w").write(s)
