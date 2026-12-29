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


def status_asks(source):
    """Only in the job `slow`: while the file `status-asks` is there, the worker's status asks 1Password at every look, as
    it always does through a Connect server. Without the file it is the release's: it remembers the vault for ten minutes."""
    if os.environ["JOB"] != "slow":
        return
    status = source / "workers/onepassword/src/backend.ts"
    text, switch = status.read_text(), 'existsSync("/run/pool/state/store/status-asks")'
    # The two releases of a line ask in different words. In the newer one a look that `past` allows isn't counted against
    # the few that a status may make, so there every look really asks too.
    known = {"vaultReason(wanted, again || limit !== undefined)": f"vaultReason(wanted, again || limit !== undefined || {switch})",
             "vaultReason(wanted, past, asking, keep)": f"vaultReason(wanted, past || {switch}, asking, keep)"}
    shipped, = [words for words in known if words in text]
    assert text.count(shipped) == 1
    status.write_text('import { existsSync } from "node:fs";\n' + text.replace(shipped, known[shipped]))
    print("The store worker's status can be told to ask 1Password at every look")


def pack(source, run):
    swap(source)
    status_asks(source)
    run("pnpm", "pack-worker", BACKEND, cwd=source)
    code = (source / "workers/onepassword/build/dist/index.js").read_text()
    assert code.count("madeupvaultaaaaaaaaaaaaaaa") == 1 and (
        source / "workers/onepassword/build/dist/core_bg.wasm").is_file()
    print("Packed the real 1Password worker over a made-up 1Password")
