"""Every job of the pool of fourteen accounts, and what runs it. The packaged 1Password worker, everything outside is made up."""
from importlib import import_module

# The job, its module and function, and what that function is told beside the usual.
STATES = ("limited", "unreachable", "silent", "late30", "late60", "paced", "refused", "odd")
JOBS = {
    **{job: ("store_states", "exercise", {"job": job}) for job in STATES},
    **{job: ("store_states", "ended", {"job": job}) for job in ("ended", "endedwrites", "endedreplaced")},
    "start": ("store_start", "exercise", {}),
    "slow": ("store_start", "exercise", {"only_slow": (400, 1000, 2000)}),
    "commit": ("store_commit", "exercise", {}),
    "token": ("store_token", "exercise", {}),
    "hour": ("store_size", "hour", {}),
    "size": ("store_size", "size", {}),
    "unused": ("store_size", "size", {"job": "unused"}),
    "dial": ("store_dial", "exercise", {}),
    "waits": ("store_waits", "exercise", {}),
    "load": ("store_load", "exercise", {}),
    "agents": ("store_agents", "exercise", {}),
    "low": ("store_low", "exercise", {"job": "low"}),
    "lowlong": ("store_low", "exercise", {"job": "lowlong"}),
    "family": ("store_family", "exercise", {}),
    "burst": ("store_burst", "exercise", {}),
    "steady": ("store_burst", "steady_load", {}),
    "busy-restarts": ("store_restarts", "exercise", {}),
    "records": ("store_records", "exercise", {}),
    "writer-time": ("store_time", "exercise", {}),
    # The same job twice, so that it runs on two machines.
    "busy": ("store_busy", "exercise", {}),
    "busy-again": ("store_busy", "exercise", {}),
    "greedy": ("store_greedy", "exercise", {}),
    "greedy-wide": ("store_greedy", "wide", {}),
    "denied": ("store_denied", "exercise", {}),
    "denied-slow": ("store_slow", "exercise", {}),
    "own-limit": ("store_places", "exercise", {}),
    # The candidate with a database that is further and further away, half of the jobs beginning with the longest way.
    **{f"distance-{order}{'-by-hand' if by_hand else ''}": ("store_distance", "exercise", {"order": order, "by_hand": by_hand})
       for order in ("up", "down") for by_hand in (False, True)},
    # Both releases on each machine, half of the jobs with the candidate first.
    **{f"long-{first}-{number}": ("store_long", "exercise", {"first": first}) for first in ("candidate", "earlier") for number in (1, 2, 3)},
    # Each release on two machines.
    **{job: ("store_quarter", "exercise", {"which": job.split("-")[1]}) for job in ("quarter-candidate", "quarter-earlier", "quarter-candidate-again", "quarter-earlier-again")},
}
BUILD, HOST = "--build-store-", "--host-store-"


def modes():
    return {BUILD + job: HOST + job for job in JOBS}


def run(mode, *usual):
    module, function, more = JOBS[mode.removeprefix(HOST)]
    getattr(import_module(module), function)(*usual, **more)
