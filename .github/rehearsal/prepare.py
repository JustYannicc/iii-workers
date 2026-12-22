"""Assemble only disposable test drivers. The two release sources come from git archive."""
import shutil
import sys
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version")
    path.write_text(text.replace(anchor, replacement))


def include(*names):
    for name in names:
        shutil.copyfile(fixtures / name, target / name)


mode, = sys.argv[1:]
assert mode in ("ports", "stops", "operator", "archive")
shutil.copytree(tests / "release_linux", target)
if mode in ("ports", "stops"):
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    if mode == "ports":
        include("ports.py")
        edit("check.py", "    if supervised_front:\n", '''    if task.name.startswith("port-"):
        command[2:3] = [HERE / "ports.py", task.name]
    if supervised_front:
''')
        extra = '''    if mode == "--host-ports":
        import ports
        ca = work / "ca"
        node_trust(host, ca)
        approval = json.loads((work / "approved.json").read_bytes())[1]
        candidate = install(work, host, approval, 2, 1)
        ports.exercise(ca, host, tasks, candidate, supervise, wait_ready)
'''
    else:
        include("planned.py")
        edit("client.mjs", 'import { readFileSync, statSync } from "node:fs";',
             'import { existsSync, readFileSync, statSync } from "node:fs";')
        anchor = "assert.equal(policy.status, 200);\n"
        edit("client.mjs", anchor, anchor + (fixtures / "turn.mjs.in").read_text())
        extra = '''    if mode == "--host-stops":
        import planned
        planned.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
'''
    edit("check.py", '    if mode == "--grace":', extra + '    elif mode == "--grace":')

if mode == "operator":
    include("settings.sh", "operator_check.py", "isolated_client.py")
    edit("inside.py", '    trace_checks.call(engine["Id"], "configuration::set", {"id": "gateway", "value": value, "flush": True})',
         '''    subprocess.run(["bash", Path(__file__).with_name("settings.sh")],
                   env={**os.environ, "ENGINE_ID": engine["Id"]}, capture_output=True, check=True, timeout=50)
    print("Operator settings script completed and confirmed the new entry")''')
    edit("inside.py", "        scenarios(host, tasks, candidate, one, cluster, supervise, wait_ready, rollback, check)",
         """        import operator_check
        operator_check.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready)""")
    # Reuse the proxy's synthetic streaming response for both client protocols.
    import json
    import re
    source = Path("examples/cliproxy/stream_test.go").read_text()
    frames = [json.loads(row) for row in re.findall(r'`(\{"type":"response\.[^`]+)`', source)]
    assert len(frames) == 8 and frames[-1]["type"] == "response.completed"
    frames[-1]["response"]["output"] = [frames[-2]["item"]]
    stream = "".join("data: " + json.dumps(frame, separators=(",", ":")) + "\n\n" for frame in frames)
    usage = (target / "usage.mjs").read_text()
    start = usage.index("          response.end(\n            'data: ")
    stop = usage.index("          );", start) + len("          );")
    edit("usage.mjs", usage[start:stop], "          response.end(" + json.dumps(stream) + ");")

if mode == "archive":
    include("archive_repro.py")
    edit("build.py", '    (work / "approved.json").write_text(json.dumps(approved))',
         '''    (work / "approved.json").write_text(json.dumps(approved))
    import archive_repro
    archive_repro.exercise(work, approved, backend, sys.modules[__name__], archive_gateway)''')
