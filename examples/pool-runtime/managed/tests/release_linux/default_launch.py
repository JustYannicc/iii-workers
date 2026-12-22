"""Compare default launcher traces and output on both exported release revisions."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch


def compare(work):
    outputs = []
    for number in (1, 2):
        root = work / f"source-{number}" / "examples/pool-runtime"
        result = subprocess.run([sys.executable, "-IBS", __file__, root], capture_output=True, timeout=45)
        assert result.returncode == 0 and result.stdout and not result.stderr, ("default launcher", number)
        outputs.append(result.stdout)
    assert outputs[0] == outputs[1], "default managed launcher behavior or output changed"
    print("Default launcher matched byte for byte on start, pause, resume, planned stop and replacements 81 and 82")


def exercise(root):
    # Run identical fixtures, loading the actual launcher from the indicated export.
    sys.path.insert(0, str(root))
    from managed import docker_task, launch
    from test_managed_grace import ServingDriver
    import test_managed_restart_loop as scenarios

    assert Path(launch.__file__).resolve() == root / "managed/launch.py"
    observations = []
    for readings in ([{}], [{"generation": "timeout"}, {}]):
        out, err = StringIO(), StringIO()
        with tempfile.TemporaryDirectory() as directory, redirect_stdout(out), redirect_stderr(err):
            driver = ServingDriver(Path(directory), readings)
            def tick(seconds):
                if driver.admitted and len(readings) == 1:
                    driver.stopping.begin()
                else:
                    driver.wait(seconds)
            with patch.object(driver.stopping, "wait", tick), patch("time.monotonic", lambda: driver.now):
                code = launch.supervise(driver, driver.stopping)
            assert code == 0 and driver.trace.count("ready") == len(readings)
            assert not (driver.task / "ready").exists()
            observations.append([code, driver.trace, driver.markers, driver.budgets, out.getvalue(), err.getvalue()])

    for code in (81, 82):
        out, err = StringIO(), StringIO()
        # Only the printed Compose project names need deterministic inputs.
        projects = iter(("a" * 24, "b" * 24))
        names = SimpleNamespace(token_hex=lambda size: next(projects))
        case = scenarios.Supervised()
        with patch.object(docker_task, "secrets", names), \
                patch.object(scenarios, "redirect_stdout", lambda _: redirect_stdout(out)), \
                patch.object(scenarios, "redirect_stderr", lambda _: redirect_stderr(err)):
            try:
                case.setUp()
                value = case.exercise(exit_code=code, declared=102_000 if code == 82 else None)
                assert (value["generation"], value["recovered"]) == (8, 1)
                assert "Managed task project" in out.getvalue() and f"exit {code}" in err.getvalue()
                observations.append([code, value["history"], out.getvalue(), err.getvalue()])
            finally:
                case.doCleanups()
    print(json.dumps(observations, sort_keys=True))


if __name__ == "__main__":
    exercise(Path(sys.argv[1]))
