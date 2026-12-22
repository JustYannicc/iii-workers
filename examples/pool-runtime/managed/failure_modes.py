"""Failure format inputs for the managed engine's nested iii Compose workers."""

INPUTS = {"events": "POOL_EVENTS_FAILURE_MODE", "onepassword": "POOL_ONEPASSWORD_FAILURE_MODE"}
MODE = "III_EFFECT_FAILURE_WIRE_MODE"


def label(role):
    return "OnePassword" if role == "onepassword" else role.title()


class FailureModeError(ValueError):
    def __init__(self, role, reason="III_EFFECT_FAILURE_WIRE_MODE must be redacted"):
        super().__init__(f"{label(role)}: {reason}")
        self.service = "engine" if role in INPUTS else role


def child_modes(backend):
    return {key: "redacted" for role, key in INPUTS.items() if role == "events" or role == backend}


def check_children(services, backend):
    engine = services.get("engine")
    env = engine.get("environment") if isinstance(engine, dict) else None
    expected = child_modes(backend)
    for role, key in INPUTS.items():
        if not isinstance(env, dict) or (key in expected and env.get(key) != "redacted"):
            raise FailureModeError(role)
        if key not in expected and key in env:
            raise FailureModeError(role, "unexpected input for an unselected backend")
    # iii Compose children inherit engine-wide variables, including stock workers.
    if MODE in env:
        raise FailureModeError("engine", "set the failure format only on individual workers")


def check_bindings(compose, backend):
    """Verify the exact child stanzas emitted by the frozen project generator."""
    containers = compose.partition("\ncontainers:\n")[2]
    lines = containers.splitlines()
    for role, key in INPUTS.items():
        if role != "events" and role != backend:
            continue
        header = "  events:" if role == "events" else '  "onepassword":'
        binding = f"      {MODE}: ${{{key}}}"
        if lines.count(header) != 1 or lines.count(binding) != 1:
            raise FailureModeError(role)
        start = lines.index(header)
        index = lines.index(binding)
        if (index <= start or lines[index - 1] != "    environment:"
                or any(not line.startswith("    ") for line in lines[start + 1:index])):
            raise FailureModeError(role)
    if compose.count(MODE + ":") != len(child_modes(backend)):
        raise FailureModeError("engine")
