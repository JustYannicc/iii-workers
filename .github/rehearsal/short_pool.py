"""Two full accounts and a fourth person: the dial has to be red and say how many accounts are missing."""
import console_browser
import inside_calls
import inside_provisioning
import seeded_weeks
from cases import case, finish, open_front, wait_ready


def exercise(host, tasks, candidate, previous, cluster, supervise, _, cutoff):
    try:
        rehearse(host, tasks, candidate, previous, cluster, supervise, None, cutoff)
    finally:
        console_browser.remove()


def join(connector):
    person = connector.expect(201, "POST", "/scim/v2/Users", {
        "schemas": [inside_provisioning.CORE + "User"], "externalId": "proof-fourth", "userName": "proof-fourth",
        "active": True})
    team = connector.find("Groups", inside_provisioning.TEAM)
    connector.change("Groups", team, {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    print("A fourth person joined through the provisioning port")


def rehearse(host, tasks, candidate, previous, cluster, supervise, _, cutoff):
    release = candidate.directory
    seeded_weeks.seed(host, cluster, cutoff)
    task = tasks / "short"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, console=True, provisioning=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log)
        open_front(project, child, token, console=True, provisioning=True)
        join(inside_provisioning.Connector(host))
        inside_calls.exercise(host, cluster)
        failures = []
        with case(failures, "figures of the short pool"):
            seeded_weeks.panels(task, project, token, release, cluster, "short")
        with case(failures, "red dial on the page"):
            console_browser.start(release)
            with console_browser.tab(host) as page:
                page.ask("panels")
                page.ask("dial 1 2")
                page.ask("pictures short")
            console_browser.stop(release)
    finish(failures)
