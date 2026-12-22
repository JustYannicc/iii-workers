"""Build the host-side managed setup commands as standalone ESM files."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
ENTRIES = {
    "trace-config.mjs": HERE / "trace-config.mjs",
    "database.mjs": REPO / "workers/pools/src/setup/database.ts",
    "generation.mjs": REPO / "workers/pools/src/setup/generation.ts",
    "outbox.mjs": REPO / "workers/pools/src/setup/outbox.ts",
    "draft-inventory.mjs": REPO / "workers/pools/scripts/draft-inventory.ts",
    "sampling-status.mjs": REPO / "workers/pools/src/setup/sampling-status.ts",
    "scope.mjs": REPO / "workers/pools/src/setup/scope.ts",
    "restore.mjs": REPO / "workers/pools/src/restore/command.ts",
}
OPTIONAL_NATIVE = {"bufferutil", "utf-8-validate"}
NODE_BUILTIN_CHECK = (
    'const { isBuiltin } = require("node:module"); '
    'const specifiers = JSON.parse(require("node:fs").readFileSync(0, "utf8")); '
    'process.stdout.write(JSON.stringify(specifiers.map(isBuiltin)));'
)


def _node_builtin_flags(specifiers):
    """Ask the pinned Node runtime which remaining imports are built-ins."""
    node = REPO / "node_modules/.bin/node"
    if not node.is_file() or not os.access(node, os.X_OK):
        raise FileNotFoundError("The repository's pinned Node executable is required")
    result = subprocess.run(
        [str(node), "-e", NODE_BUILTIN_CHECK],
        cwd=REPO,
        env={"PATH": os.defpath},
        check=True,
        input=json.dumps(specifiers),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=10,
    )
    flags = json.loads(result.stdout)
    if (
        not isinstance(flags, list)
        or len(flags) != len(specifiers)
        or any(type(flag) is not bool for flag in flags)
    ):
        raise ValueError("Node did not identify its built-in modules")
    return flags


def stage_commands(context):
    """Build a fresh context containing only independent host command files."""
    context = Path(context)
    if context.exists() or context.is_symlink():
        raise FileExistsError(context)
    if not context.parent.is_dir() or context.parent.resolve() != context.parent:
        raise ValueError("Expected an existing physical parent for the command context")
    sdk_manifest = context.parent / "package.json"
    if sdk_manifest.exists() or sdk_manifest.is_symlink():
        raise FileExistsError(sdk_manifest)

    esbuild = REPO / "node_modules/.bin/esbuild"
    installed_sdk_manifest = REPO / "node_modules/iii-sdk/package.json"
    if not esbuild.is_file() or esbuild.is_symlink():
        raise FileNotFoundError("The repository's installed esbuild is required")
    if installed_sdk_manifest.is_symlink() or not installed_sdk_manifest.is_file():
        raise FileNotFoundError("The installed iii-sdk package manifest is required")
    try:
        sdk_version = json.loads(installed_sdk_manifest.read_text(encoding="utf-8"))["version"]
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as error:
        raise ValueError("The installed iii-sdk version is invalid") from error
    if not isinstance(sdk_version, str) or not sdk_version:
        raise ValueError("The installed iii-sdk version is invalid")
    for name, entry in ENTRIES.items():
        if entry.is_symlink() or not entry.is_file():
            raise FileNotFoundError(f"Missing managed command source: {name}")

    runtime_imports = []
    with tempfile.TemporaryDirectory(dir=context.parent, prefix=".managed-commands-") as temporary:
        staged = Path(temporary) / "commands"
        staged.mkdir(mode=0o700)
        for name, entry in ENTRIES.items():
            target = staged / name
            metafile = Path(temporary) / f"{name}.meta.json"
            subprocess.run(
                [
                    str(esbuild),
                    str(entry),
                    "--bundle",
                    "--platform=node",
                    "--format=esm",
                    "--target=node26",
                    "--packages=bundle",
                    "--external:bufferutil",
                    "--external:utf-8-validate",
                    "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
                    f"--metafile={metafile}",
                    "--log-level=warning",
                    f"--outfile={target}",
                ],
                cwd=REPO,
                env={"PATH": os.defpath},
                check=True,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                timeout=60,
            )
            if target.is_symlink() or not target.is_file() or target.stat().st_size == 0:
                raise ValueError(f"Bundler did not produce {name}")
            target.chmod(0o444)

            if metafile.is_symlink() or not metafile.is_file():
                raise ValueError(f"Bundler did not report imports for {name}")
            try:
                data = json.loads(metafile.read_text(encoding="utf-8"))
                outputs = data["outputs"]
                if not isinstance(outputs, dict) or len(outputs) != 1:
                    raise ValueError
                imports = next(iter(outputs.values()))["imports"]
                if not isinstance(imports, list):
                    raise ValueError
            except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
                raise ValueError(f"Bundler did not report imports for {name}") from error
            for imported in imports:
                specifier = imported.get("path") if isinstance(imported, dict) else None
                if not isinstance(specifier, str):
                    raise ValueError(f"Bundler reported an invalid import for {name}")
                runtime_imports.append((name, specifier))

        if runtime_imports:
            checked_imports = [
                (name, specifier)
                for name, specifier in runtime_imports
                if specifier not in OPTIONAL_NATIVE
            ]
            flags = _node_builtin_flags([specifier for _, specifier in checked_imports])
            for (name, specifier), builtin in zip(checked_imports, flags):
                if not builtin:
                    raise ValueError(f"Unexpected runtime import in {name}: {specifier}")

        manifest = Path(temporary) / "package.json"
        manifest.write_text(json.dumps({"version": sdk_version}) + "\n", encoding="utf-8")
        manifest.chmod(0o444)
        staged.chmod(0o700)
        os.link(manifest, sdk_manifest)
        try:
            os.rename(staged, context)
        except BaseException:
            sdk_manifest.unlink()
            raise
    return context
