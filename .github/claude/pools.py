"""Installs the two releases with their made-up Claude, and starts one pool after the other."""
from contextlib import contextmanager
import json

import database
import fixtures
import members
import observe
import outside
import routes
import told
from cases import open_front, wait_ready


class Pools:
    """The host as the jobs see it. `pool` is one start of the supervised front."""

    def __init__(self, host, tasks, supervise, new, old, earlier, cluster, provider, *, slack):
        self.host, self.tasks, self.supervise, self.slack = host, tasks, supervise, slack
        self.new, self.old, self.earlier = new, old, earlier
        self.cluster, self.provider, self.told = cluster, provider, None

    @contextmanager
    def pool(self, name, *, installed=None, sampling=True, **more):
        release, place = (installed or self.new).directory, self.tasks / name
        if self.slack:
            more["slack"] = True
        with self.supervise(self.host, release, place, "--sampling-inputs" if sampling else "--snapshot-only",
                            supervised_front=True, **more) as (child, log):
            project, token = wait_ready(child, place, log)
            open_front(project, child, token)
            self.told.serve(release, place)
            yield child, place, project
            assert child.poll() is None, "The pool ended by itself"
            self.provider.sound()

    @contextmanager
    def listening(self):
        if not self.slack:
            self.told = told.Told(self.host / "engine/state")
            try:
                yield
            finally:
                self.told.end()
            return
        told.prepare_slack(self.host)
        with outside.installed(self.new.directory) as messages:
            self.told = told.Told(self.host / "engine/state", messages)
            try:
                yield
            finally:
                self.told.end()


@contextmanager
def prepared(work, host, tasks, install, node_trust, supervise, *, first, **configured):
    """Both releases unpacked, the database and one snapshot of the candidate, with its own draft put in place.
    `first` says what the made-up Claude shows from the beginning."""
    ca = work / "ca"
    node_trust(host, ca)
    earlier, later = json.loads((work / "approved.json").read_bytes())
    old = install(work, host, earlier, 1, 1)
    new = install(work, host, later, 2, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in new.images}))
    with database.provision(host, new.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        members.configure(host, **configured)
        provider = members.Provider(host / "engine/state")
        first(provider)
        task = tasks / "initial"
        with supervise(host, new.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, new.images, task, 2, host / "engine", False)
            members.declare(host, new.directory, project, {slot: members.ALL for slot in members.SLOTS})
            print("LIMITS the proxy sees", json.dumps(members.windows(project)), flush=True)
            check(project, new.images, directory_only=True)
        pools = Pools(host, tasks, supervise, new, old, earlier, cluster, provider, slack=True)
        with pools.listening():
            yield pools
