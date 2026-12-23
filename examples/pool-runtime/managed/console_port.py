"""The console's own engine listener: loopback inside the task until --console publishes it."""

PORT = 39875
HOST_PORT = 18375
# Console sessions live here, so the engine itself keeps them off every name the pool uses.
NAMESPACE = "console"
PANELS = ("pool", "health", "gauges", "claude-weeks", "tools", "usage", "forecast", "planning-status")
EXPOSED = (
    *("gateway::team::" + name for name in PANELS),
    "gateway::pool::mode",
    "engine::functions::list",
    "engine::workers::list",
    # A worker id and nothing more. engine::on-functions-changed is left out: the engine filters the
    # list above by these rules, but sends that event with every function of the pool.
    "engine::on-workers-changed",
)
# What the console and its tabs register, reachable only in their namespace.
OWN = ("ade::*", "iii::console::*", "*::console-*")
PUBLISHED = {"host_ip": "127.0.0.1", "published": HOST_PORT, "target": PORT, "protocol": "tcp"}
ENGINE_ENV = {"POOL_CONSOLE_HOST": "0.0.0.0"}
GATEWAY_ENV = {"GATEWAY_MANAGED_CONSOLE": "1"}


def manager():
    """The frozen engine entry. Both checks live in Gateway, so without it nobody is admitted."""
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
        "        expose_functions:\n"
        + "".join(rules)
    )
