"""Check the isolated host command bundle and its failure behavior."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from managed import pack_commands


class ManagedCommands(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.root = Path()
        self.context = Path()

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.context = self.root / "commands"

    def test_stages_only_five_private_standalone_commands(self):
        self.assertEqual(
            set(pack_commands.ENTRIES),
            {
                "database.mjs",
                "generation.mjs",
                "outbox.mjs",
                "scope.mjs",
                "restore.mjs",
            },
        )
        self.assertEqual(pack_commands.ENTRIES["restore.mjs"].name, "command.ts")
        calls = []

        def bundle(args, **kwargs):
            if "-e" in args:
                specifiers = json.loads(kwargs["input"])
                return pack_commands.subprocess.CompletedProcess(
                    args,
                    0,
                    stdout=json.dumps([item in {"node:fs", "node:module"} for item in specifiers]),
                    stderr="",
                )
            calls.append((args, kwargs))
            output = next(
                arg.removeprefix("--outfile=")
                for arg in args
                if arg.startswith("--outfile=")
            )
            metafile = next(
                arg.removeprefix("--metafile=")
                for arg in args
                if arg.startswith("--metafile=")
            )
            Path(output).write_text("#!/usr/bin/env node\n", encoding="utf-8")
            Path(metafile).write_text(
                json.dumps(
                    {
                        "outputs": {
                            output: {
                                "imports": [
                                    {"path": "node:fs", "external": True},
                                    {"path": "node:module", "external": True},
                                    {"path": "bufferutil", "external": True},
                                    {"path": "utf-8-validate", "external": True},
                                ]
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )

        with patch.object(pack_commands.subprocess, "run", bundle):
            result = pack_commands.stage_commands(self.context)

        self.assertEqual(result, self.context)
        self.assertEqual({entry.name for entry in result.iterdir()}, set(pack_commands.ENTRIES))
        manifest = json.loads((self.root / "package.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest, {
            "version": json.loads(
                (pack_commands.REPO / "node_modules/iii-sdk/package.json").read_text(
                    encoding="utf-8"
                )
            )["version"]
        })
        self.assertEqual((self.root / "package.json").stat().st_mode & 0o777, 0o444)
        self.assertEqual(len(calls), 5)
        for args, options in calls:
            self.assertIn("--bundle", args)
            self.assertIn("--format=esm", args)
            self.assertIn("--platform=node", args)
            self.assertIn("--packages=bundle", args)
            self.assertIn("--external:bufferutil", args)
            self.assertIn("--external:utf-8-validate", args)
            self.assertTrue(any(arg.startswith("--metafile=") for arg in args))
            self.assertEqual(options["env"], {"PATH": pack_commands.os.defpath})
            self.assertEqual(options["stdout"], pack_commands.subprocess.DEVNULL)
        for output in result.iterdir():
            self.assertEqual(output.stat().st_mode & 0o777, 0o444)
            self.assertFalse(output.is_symlink())

    def test_existing_destination_is_never_reused(self):
        self.context.mkdir()
        with self.assertRaises(FileExistsError):
            pack_commands.stage_commands(self.context)

    def test_existing_sdk_manifest_is_never_reused(self):
        manifest = self.root / "package.json"
        original = '{"name":"existing"}\n'
        manifest.write_text(original, encoding="utf-8")
        with self.assertRaises(FileExistsError):
            pack_commands.stage_commands(self.context)
        self.assertEqual(manifest.read_text(encoding="utf-8"), original)
        self.assertFalse(self.context.exists())

    def test_build_failure_leaves_no_partial_destination(self):
        with patch.object(pack_commands.subprocess, "run", side_effect=RuntimeError("build failed")):
            with self.assertRaisesRegex(RuntimeError, "build failed"):
                pack_commands.stage_commands(self.context)
        self.assertFalse(self.context.exists())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_rejects_a_bundle_that_still_imports_workspace_code(self):
        def bundle(args, **kwargs):
            if "-e" in args:
                specifiers = json.loads(kwargs["input"])
                return pack_commands.subprocess.CompletedProcess(
                    args,
                    0,
                    stdout=json.dumps([item.startswith("node:") for item in specifiers]),
                    stderr="",
                )
            output = next(
                arg.removeprefix("--outfile=")
                for arg in args
                if arg.startswith("--outfile=")
            )
            metafile = next(
                arg.removeprefix("--metafile=")
                for arg in args
                if arg.startswith("--metafile=")
            )
            Path(output).write_text('import "workspace-only";\n', encoding="utf-8")
            Path(metafile).write_text(
                json.dumps(
                    {
                        "outputs": {
                            output: {
                                "imports": [
                                    {"path": "workspace-only", "external": True}
                                ]
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )

        with patch.object(pack_commands.subprocess, "run", bundle):
            with self.assertRaisesRegex(ValueError, "Unexpected runtime import"):
                pack_commands.stage_commands(self.context)
        self.assertFalse(self.context.exists())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_rejects_a_symlink_parent(self):
        actual = self.root / "actual"
        actual.mkdir()
        linked = self.root / "linked"
        linked.symlink_to(actual, target_is_directory=True)
        with self.assertRaises(ValueError):
            pack_commands.stage_commands(linked / "commands")


if __name__ == "__main__":
    unittest.main()
