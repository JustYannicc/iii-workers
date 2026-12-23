"""The console's own engine listener: loopback inside the task until --console publishes it."""
import json
import subprocess

PORT = 39875
HOST_PORT = 18375
# Console sessions live here, so the engine itself keeps them off every name the pool uses.
NAMESPACE = "console"
PANELS = ("pool", "health", "gauges", "live-limits", "claude-weeks", "tools", "usage", "forecast",
          "planning-status")
EXPOSED = (
    *("gateway::team::" + name for name in PANELS),
    "gateway::pool::mode",
    "engine::functions::list",
    "engine::workers::list",
    # A worker id and nothing more. engine::on-functions-changed is left out: the console does not
    # need to hear of the pool's own functions.
    "engine::on-workers-changed",
)
# What the console and its tabs register, reachable only in their namespace.
OWN = ("ade::*", "iii::console::*", "*::console-*")
PUBLISHED = {"host_ip": "127.0.0.1", "published": HOST_PORT, "target": PORT, "protocol": "tcp"}
ENGINE_ENV = {"POOL_CONSOLE_HOST": "0.0.0.0"}
GATEWAY_ENV = {"GATEWAY_MANAGED_CONSOLE": "1"}


def manager():
    """The frozen engine entry. All three checks live in Gateway, so without it nobody is admitted."""
    rules = [f'          - {{ match: "{name}" }}\n' for name in EXPOSED]
    rules += [f'          - {{ match: "{name}", namespace: {NAMESPACE} }}\n' for name in OWN]
    return (
        '    "iii-worker-manager#console":\n'
        '      host: "${POOL_CONSOLE_HOST:127.0.0.1}"\n'
        f"      port: {PORT}\n"
        # A restarted console waits for its old connection instead of giving up for good. Only
        # console sessions can hold or wait for a name in their namespace.
        "      worker_name_conflict: wait\n"
        "      rbac:\n"
        "        auth_function_id: gateway::console::admit\n"
        "        on_function_registration_function_id: gateway::console::register\n"
        # Observing is narrower than the list below: worker changes and the console's own functions.
        "        on_observer_registration_function_id: gateway::console::observe\n"
        "        expose_functions:\n"
        + "".join(rules)
    )


# While the port is published the supervisor asks only for functions in the pool's own namespace,
# where no session can register.
GATEWAY = "gateway::pool::mode"


def worker_functions(workers, backend):
    """A function that each expected worker serves as long as it is connected."""
    return {"state::get": "state", "cron::on-tick": "cron", "secrets::get": "secrets",
            "tailscale::egress::status": "tailscale", "events::status": "events",
            backend + "::secrets::get": backend, GATEWAY: "gateway",
            **{name + "::status": name for name in workers}}


def owners(call, ids):
    """Which worker serves each of these pool functions. One nobody serves is left out."""
    rows = call("engine::functions::info", "--json",
                json.dumps({"function_ids": sorted(ids), "namespace": "default"})).get("functions")
    if not isinstance(rows, list):
        return None
    return {row["function_id"]: row["worker_name"] for row in rows if "error" not in row}


def gateway_rows(call):
    """Gateway's own registration, as the worker listing would show it."""
    def serving():
        found = owners(call, [GATEWAY])
        if found is None:
            raise ValueError("Gateway registration unverified")
        return found.get(GATEWAY) == "gateway"

    if not serving():
        return []
    try:
        worker = call("engine::workers::info", "--json", '{"name":"gateway","namespace":"default"}')["worker"]
    except subprocess.CalledProcessError:
        # The engine also answers a worker that has just left with an error.
        if serving():
            raise
        return []
    return [worker] if worker["status"] == "connected" else []
