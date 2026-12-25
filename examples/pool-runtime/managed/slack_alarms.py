"""Stock Slack as an optional child of the pool's engine. It carries Watch's messages out and takes nothing in."""
import os
import stat

from managed.task_files import UID, bind, require

# The published slack 0.2.10 for Linux ARM64: the package and the one executable inside it.
VERSION = "0.2.10"
URL = f"https://api.workers.iii.dev/download/slack/{VERSION}/aarch64-unknown-linux-gnu"
ARCHIVE_SHA256 = "4c6ad0222bee55837e6bd89250369945732f5cfd80271732a6af80034aa21eb2"
BINARY_SHA256 = "ca76aae64ea92f4717ef8403b13610cd1bf190344bc6e16d18a2940a8c940a48"

# The frozen project with Slack stands beside the ordinary one. Without --slack nothing reads it.
PROJECT = "worker-compose.slack"
ENGINE_ENV = {"POOL_SLACK": "1"}
SETTINGS = "default-slack"
FOLDER = "slack"
TOKEN = "token"
TARGET = "/private/slack"


def project(compose):
    """The frozen project plus Slack, which no other child waits for and whose failure stops nothing."""
    return compose + (
        "  slack:\n"
        "    worker: path://./workers/slack\n"
        "    required: false\n"
        "    scripts:\n"
        # Compose children inherit the engine's environment, so the token is read here, by Slack alone.
        f'      run: SLACK_BOT_TOKEN="$(cat {TARGET}/{TOKEN})" exec ./slack\n'
        # Named, so that Compose adopts no older entry under another name.
        f"    config_name: {SETTINGS}\n"
        "    config_override:\n"
        # engine_start.py drops what was stored. Pinned here too: no other token, nothing that lets messages in.
        '      bot_token: ""\n'
        '      user_token: ""\n'
        '      app_token: ""\n'
        '      signing_secret: ""\n'
        '      public_base_url: ""\n'
        '      default_workspace: ""\n'
        # Only the engine's own environment can name another address. A stored one is gone.
        '      api_base_url: "${POOL_SLACK_API:https://slack.com/api}"\n'
        # Watch gives up after five seconds and sends again. End Slack's own attempt before that.
        "      timeout_ms: 4000\n"
        "    restart: always\n"
    )


def mount(root):
    """Bind the folder, not the file: a missing or replaced token never changes the task's layout."""
    return bind(root / FOLDER, TARGET)


def prepare(root):
    """Make the folder if it is missing. Not while planning, so a start refused for its Docker leaves none behind."""
    folder = root / FOLDER
    try:
        folder.mkdir(mode=0o700)
        os.chown(folder, UID["engine"], -1)
    except FileExistsError:
        pass
    info = folder.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == UID["engine"]
            and stat.S_IMODE(info.st_mode) == 0o700)


def token_readable(root):
    try:
        info = (root / FOLDER / TOKEN).lstat()
    except OSError:
        return False
    return (stat.S_ISREG(info.st_mode) and 0 < info.st_size <= 512 and info.st_uid == UID["engine"]
            and stat.S_IMODE(info.st_mode) in (0o400, 0o600))
