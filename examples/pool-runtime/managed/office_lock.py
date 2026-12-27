"""Whether this host can run the office route's program under its lock.

The kernel then keeps that program from connecting past the office. The release switches the lock on and the
pool asks the running route for it before every connection. This says early, and in words, what is missing. Run by
itself it also asks a pool that serves here, so that an upgrade is not refused only once that pool is stopped.
"""
import ctypes
import json
import subprocess
import sys

QUERY = 444, 1  # landlock_create_ruleset(2) and the flag that only asks for its version
TCP_SINCE = 4  # Linux 6.7
ENGINE = ["docker", "ps", "--quiet", "--no-trunc", "--filter", "label=com.docker.compose.service=engine"]
SOCKETS = "/opt/pool/project/data/tailscale-egress/*/tailscaled.sock"
# Of each route's own program, what its network asks of this machine. Nothing else leaves the container.
ASK = f"""
import glob, json, subprocess
asked = []
for socket in glob.glob({SOCKETS!r}):
    text = subprocess.run(["tailscale", "--socket=" + socket, "status", "--json", "--peers=false"],
                          capture_output=True, timeout=10).stdout
    asked += (json.loads(text)["Self"].get("CapMap") or {{}}).keys()
print(json.dumps(sorted(asked)))
"""
FLOW_LOGS = "https://tailscale.com/cap/data-plane-audit-logs"


def version():
    """What this kernel's Landlock can do, or less than 1 where there is none."""
    if sys.platform != "linux":
        return 0
    number, ask = QUERY
    call = ctypes.CDLL(None).syscall
    call.restype = ctypes.c_long
    return call(ctypes.c_long(number), None, ctypes.c_size_t(0), ctypes.c_uint32(ask))


def refusal():
    """One sentence for a host whose kernel cannot lock the route, or None."""
    if version() < TCP_SINCE:
        return ("this host's kernel cannot keep the office route's program from connecting past the office. "
                "It needs Linux 6.7 or newer with Landlock switched on")
    return None


def asked_of_the_node():
    """What the Tailscale network asks of the pool that runs here, or None where no pool answers."""
    try:
        engines = subprocess.run(ENGINE, check=True, capture_output=True, text=True, timeout=10).stdout.split()
        if len(engines) != 1:
            return None
        done = subprocess.run(["docker", "exec", engines[0], "python3", "-I", "-c", ASK], check=True,
                              capture_output=True, text=True, timeout=30)
        return json.loads(done.stdout) or None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def main():
    if refused := refusal():
        return "Not ready: " + refused + "."
    asked = asked_of_the_node()
    if asked is None:
        print("The kernel can lock the office route. No running pool answered, so its Tailscale network was not checked: "
              "look in the Tailscale admin console whether network flow logs are on. They must be off for this network.")
        return 0
    if FLOW_LOGS in asked:
        return ("Not ready: this Tailscale network requires its machines to send logs (network flow logs). The locked "
                "office route's cannot send any, so the pool would stay closed until they are switched off.")
    print("This host can run the release: the kernel can lock the office route, and its Tailscale network asks for no logs.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
