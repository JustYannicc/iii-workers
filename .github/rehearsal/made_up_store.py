"""The packaged 1Password worker over a made-up 1Password, and the route stand-in as one file."""
import os
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
BACKEND, VAULT = "onepassword", "Proof"
SDK_VERSION = '(0, import_node_module.createRequire)(import_meta.url)("../package.json")'


def route(checkout, output):
    """The tailscale program's place. It answers the pool's two questions and ends every connection itself."""
    bundled = output.with_suffix(".cjs")
    subprocess.run([checkout / "node_modules/.bin/esbuild", HERE / "egress_worker.ts", "--bundle", "--platform=node",
                    "--format=cjs", "--target=node26", "--external:bufferutil", "--external:utf-8-validate",
                    "--log-level=error", f"--outfile={bundled}"], check=True, capture_output=True)
    code = bundled.read_text()
    # The SDK looks for its own version beside itself. This file stands alone.
    assert code.count(SDK_VERSION) == 1
    code = code.replace(SDK_VERSION, '{ version: "0.28.0" }')
    help_text = 'if (process.argv[2] === "--help") { console.log("made-up route --config FILE"); process.exit(0); }\n'
    stop = 'for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => process.exit(0));\n'
    output.write_text("#!/usr/bin/env node\n" + help_text + stop + code)
    output.chmod(0o555)
    bundled.unlink()


def build(work):
    route(Path.cwd(), work / "tailscale")
    return BACKEND


def swap(source):
    """Put the stand-in where 1Password's client is, in this disposable source tree only."""
    dist = (source / "workers/onepassword/node_modules/@1password/sdk").resolve(strict=True) / "dist"
    assert dist.is_relative_to(source.resolve())
    entry, shipped = dist / "sdk.js", dist / "sdk-as-shipped.js"
    assert not shipped.exists()
    # Renamed and written anew, never written through: pnpm can share one file between checkouts.
    os.rename(entry, shipped)
    shutil.copyfile(HERE / "made_up_sdk.js", entry)
    return entry, shipped


def waiting(source):
    """A trial, not the release: a request may wait 15 seconds for its turn instead of five. Only in the job `patient`."""
    if os.environ["JOB"] != "patient":
        return
    config = source / "workers/gateway/src/team/config.ts"
    text, shipped = config.read_text(), 'amount("POOL_MAX_WAIT_MS", 5000, lifetime)'
    assert text.count(shipped) == 1
    config.write_text(text.replace(shipped, shipped.replace("5000", "15_000")))
    print("TRIAL VALUE: a request may wait 15 seconds for its turn")


def status_asks(source):
    """Only in the jobs `start`, `slowly` and `quicker`: while the file `status-asks` is there, the worker's status asks 1Password at every look, as
    it always does through a Connect server. Without the file it is the release's: it remembers the vault for ten minutes."""
    if os.environ["JOB"] not in ("start", "slowly", "quicker"):
        return
    status = source / "workers/onepassword/src/backend.ts"
    text, shipped = status.read_text(), "vaultReason(wanted, again || limit !== undefined)"
    assert text.count(shipped) == 1
    status.write_text('import { existsSync } from "node:fs";\n' + text.replace(
        shipped, 'vaultReason(wanted, again || limit !== undefined || existsSync("/run/pool/state/store/status-asks"))'))
    print("The store worker's status can be told to ask 1Password at every look")


def pack(source, run):
    swap(source)
    status_asks(source)
    run("pnpm", "pack-worker", BACKEND, cwd=source)
    code = (source / "workers/onepassword/build/dist/index.js").read_text()
    assert code.count("madeupvaultaaaaaaaaaaaaaaa") == 1 and (
        source / "workers/onepassword/build/dist/core_bg.wasm").is_file()
    print("Packed the real 1Password worker over a made-up 1Password")
