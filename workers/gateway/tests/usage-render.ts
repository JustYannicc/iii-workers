// The console provides its components through an import map. Supply a static
// host for server rendering, with a fixed reader locale and time zone.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { vi } from "vitest";

import type { Panel } from "../ui/src/team/fresh-read.ts";
import type { UsageDays, UsageReport } from "../ui/src/team/panels-state.ts";

interface Renderer {
  teamMarkup: (panel: Panel<UsageReport>, days: UsageDays) => string;
  personalMarkup: (
    state: "loading" | "failed" | "recorded" | "empty",
    unattributedChatGPTSince?: string
  ) => string;
}

export const renderUsage = async (): Promise<Renderer> => {
  const dir = await mkdtemp(path.join(tmpdir(), "usage-render-"));
  try {
    const outfile = path.join(dir, "render.cjs");
    const fixtures = path.join(import.meta.dirname, "../ui/fixtures");
    await build({
      entryPoints: [path.join(fixtures, "usage-render.tsx")],
      platform: "node",
      inject: [path.join(import.meta.dirname, "usage-locale.ts")],
      bundle: true,
      outfile,
      jsx: "automatic",
      alias: {
        "@iii-dev/console-ui": path.join(fixtures, "usage-host.tsx"),
        ...Object.fromEntries(
          ["format", "hooks", "ui-classes"].map((entry) => {
            const specifier = `@iii-dev/console-ui/${entry}`;
            return [specifier, fileURLToPath(import.meta.resolve(specifier))];
          })
        ),
      },
    });
    return await vi.importActual<Renderer>(outfile);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
