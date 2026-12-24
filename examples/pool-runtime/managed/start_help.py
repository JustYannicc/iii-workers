"""Say in fixed words what usually stops an explicit start. Never print an input, path or reply."""
import errno
import json
import socket
import subprocess
import sys
from urllib.parse import urlsplit

from managed.task_files import private
from managed.trace_policy import SettingsMissing

REFUSED = {
    "task_not_fresh": "The task directory already exists. Choose a new path.",
    "task_parent_invalid": "The parent of the task directory must belong to this administrator and be writable by nobody else.",
    "input_parent_invalid": "The input directory must belong to this administrator with mode 0700.",
    "input_file_invalid": "Every input file must exist, hold data, have one link, belong to this administrator and have mode 0400 or 0600.",
    "pool_invalid": "The pool name may hold only letters, digits, dots, underscores and dashes.",
    "database_target_invalid": "The writer, watch, ledger and tools files must name the same database, each with its own login.",
    "access_config_invalid": "access.json must be a JSON object with databaseUrl.",
    "watch_config_invalid": "watch.json must be a JSON object with a reporting time zone.",
}


def say(text):
    if text:
        print(text, file=sys.stderr, flush=True)


def database(login, seconds):
    """Tell an unreachable database from one that answered and refused."""
    try:
        url = urlsplit(private(login).decode().strip())
        with socket.create_connection((url.hostname, url.port or 5432), timeout=seconds):
            pass
    except OSError:
        return "Cannot connect to the database host. Check its address, port and firewall."
    except ValueError:
        return None
    return "The database host answers. Check the login names, passwords, certificate trust, grants, " \
           "pool name and watch-alias.key."


def service(driver, name):
    """Name a missing image or a busy port after Docker refused to start a service."""
    try:
        plan = json.loads(driver.base.read_bytes())["services"][name]
        try:
            driver.docker("image", "inspect", "--format", "{{.Id}}", plan.get("image", driver.host["POOLS_IMAGE"]))
        except subprocess.CalledProcessError:
            # Only a daemon that answers can say that the image is missing.
            driver.docker("version", "--format", "{{.Server.Version}}")
            return f"Docker cannot find the image for {name}. Run managed/installed.py pull."
        for port in plan.get("ports", []):
            address = port["host_ip"], port["published"]
            with socket.socket() as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    probe.bind(address)
                except OSError as error:
                    if error.errno == errno.EADDRINUSE:
                        return f"Port {address[1]} on {address[0]} is already in use. Stop the program that holds it."
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        pass
    return None


def trace_policy(error):
    if isinstance(error, SettingsMissing):
        say("Engine trace settings are missing and an engine may have run here. Check that the engine storage "
            "is mounted, then restore config/iii-observability.yaml. Never write a new one. "
            "Only for a new engine directory on a host that has run another, start with --new-engine.")
    else:
        say("Engine trace policy refused. Reconcile the stopped host before starting.")
