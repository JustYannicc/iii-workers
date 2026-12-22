"""Constrain a synthetic loopback client before the real Access image starts."""
import errno
import json
from pathlib import Path
import runpy
import socket
import struct
import subprocess
import sys
import time


def allocate():
    low, high = map(int, Path("/proc/sys/net/ipv4/ip_local_port_range").read_text().split())
    assert low <= 39871 and high >= 39874
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen()
    clients = []
    for _ in range(3):
        client = socket.socket()
        # Linux IP_LOCAL_PORT_RANGE constrains only this socket. Keep both
        # possible source ports occupied on the same four-tuple destination.
        client.setsockopt(socket.IPPROTO_IP, 51, struct.pack("=I", (39873 << 16) | 39872))
        try:
            client.connect(server.getsockname())
        except OSError as error:
            assert error.errno == errno.EADDRNOTAVAIL
            break
        clients.append(client)
    ports = sorted(c.getsockname()[1] for c in clients)
    assert ports in ([39872, 39873], [39873])
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", 39872))
            probe.listen()
        except OSError as error:
            assert error.errno == errno.EADDRINUSE and 39872 in ports
        else:
            assert 39872 not in ports
    if sys.argv[2] == "port-explicit":
        busy = socket.socket()
        busy.bind(("127.0.0.1", 39872))
        busy.listen()
    print("SCIM allocated" if 39872 in ports else "SCIM reserved", flush=True)
    sys.stdin.read()


def launch():
    task = sys.argv.pop(1)
    installed = Path.cwd() / "managed" / "installed.py"
    source = str(installed.with_name("docker_task.py"))
    held = None

    def before_access(frame, event, _):
        nonlocal held
        if (event != "call" or frame.f_code.co_filename != source
                or frame.f_code.co_name != "start" or frame.f_locals.get("name") != "access"):
            return
        sys.setprofile(None)
        engine = frame.f_locals["self"].started["engine"]
        held = subprocess.Popen(["docker", "exec", "-i", engine, "python3", "-IBSu", "-c",
                                 Path(__file__).read_text(), "--allocate", task],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        result = held.stdout.readline()
        assert result in (b"SCIM allocated\n", b"SCIM reserved\n")
        print(result.decode().strip(), flush=True)

    sys.setprofile(before_access)
    try:
        runpy.run_path(str(installed), run_name="__main__")
    finally:
        sys.setprofile(None)
        if held:
            held.communicate(timeout=10)


def exercise(work, host, tasks, supervise, wait_ready, node_trust):
    import database
    import fixtures
    import observe
    import routes
    import sampling
    from installation import install

    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    first = install(work, host, approval, 2, 1)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in first.images}))
    with database.provision(host, first.directory, ca) as (dsn, _), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, first.directory, task, "--snapshot-only") as (child, log):
            project, token = wait_ready(child, task, log)
            container = observe.processes(project)["pools"]["Id"]
            sampling.bootstrap(host, first.directory, project, task, container)
            database.compete(task)
        assert not observe.containers(project)
        print("Initial start and clean stop passed", token)
        import host_observer
        reader = host_observer.HostObserver(first.directory)
        reader.terminal(token, 1)
        for cycle in range(1, 11):
            task = tasks / f"port-{cycle}"
            with supervise(host, first.directory, task, "--sampling-inputs") as (child, log):
                project, current = wait_ready(child, task, log)
                assert current == token + 1 and "SCIM reserved" in log.read_text().splitlines()
                token = current
                members = observe.processes(project)
                assert set(members) == set(observe.IDENTITIES)
                assert all(row["State"]["Running"] and not row["RestartCount"] for row in members.values())
                assert members["engine"]["HostConfig"]["Sysctls"]["net.ipv4.ip_local_reserved_ports"] == "8317,39869,39871-39872,39874"
                assert all(row["HostConfig"]["LogConfig"]["Type"] == "none" for row in members.values())
                database.compete(task)
                assert child.poll() is None and int((task / "ready").read_text()) == token
            assert not observe.containers(project)
            reader.terminal(token, cycle + 1)
            print("Restart cycle", cycle, "generation", token, "SCIM reserved, competitor refused, clean TERM")
        task = tasks / "port-explicit"
        with supervise(host, first.directory, task, "--sampling-inputs", expected_result=1) as (child, log):
            observed = set()
            end = time.monotonic() + 90
            while child.poll() is None and time.monotonic() < end:
                lines = log.read_text().splitlines()
                if lines and lines[0].startswith("Managed task project managed-"):
                    project = lines[0].split()[-1]
                    access = observe.processes(project).get("access")
                    if access:
                        state = access["State"]
                        row = (state["Status"], state["ExitCode"])
                        if row not in observed and row[0] in ("running", "exited"):
                            print("Supervisor service access", *row)
                            observed.add(row)
                time.sleep(0.1)
            assert child.poll() == 1 and ("exited", 105) in observed
            assert not observe.containers(project)
            lines = log.read_text().splitlines()
            assert "SCIM reserved" in lines
            assert "Managed service exit access scim_port_in_use" in lines
            assert "Managed task failed during Access and Pools readiness: a managed service exited" in lines
            assert "Managed task did not stop cleanly. Verify every service is down." in lines
            print("Explicit conflicting listener produced the expected content-free startup refusal")


if __name__ == "__main__":
    if sys.argv[1] == "--allocate":
        allocate()
    else:
        launch()
