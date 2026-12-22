import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { upload } from "@iii-workers/pools-tools/client";
import { expect, it } from "vitest";

import { run } from "../src/cli.ts";
import { fixture } from "./fixture.ts";

const origin = "https://example.com";
it.each([
  ["refused", /denied/iu],
  ["lost", /may have succeeded/u],
  ["unavailable", /may have succeeded/u],
] as const)(
  "a %s tools grant leaves pending counts alone",
  async (failure, warning) => {
    const f = fixture();
    await f.signed();
    const folder = path.join(f.home, ".config", "pools");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, "tools.json"),
      JSON.stringify({ enabled: true, origin, bindings: [] })
    );
    expect(await upload(origin, f.modelKey, f.home)).toBe("empty");
    const counts = path.join(folder, "counts");
    const [file] = readdirSync(counts);
    if (file === undefined) {
      throw new Error("Missing counter store");
    }
    const db = new DatabaseSync(path.join(counts, file));
    try {
      db.exec(`INSERT INTO counts VALUES
      (date('now','-6 days','weekday 1'), 'jira', 'get_issue', 7, NULL)`);
      if (failure === "refused") {
        f.replies.push(
          Response.json({ error: "access_denied" }, { status: 403 })
        );
      } else if (failure === "unavailable") {
        f.replies.push(
          Response.json({ error: "managed_unavailable" }, { status: 503 })
        );
      }
      const attempt = run(f.rt, ["tools", "upload"]);
      await expect(attempt).rejects.toThrow(
        "This command did not drain local counters."
      );
      await expect(attempt).rejects.toThrow(warning);
      await expect(attempt).rejects.not.toThrow(f.session);
      expect(f.requests).toHaveLength(1);
      expect(db.prepare("SELECT count FROM counts").all()).toEqual([
        { count: 7 },
      ]);
      expect(f.output).toEqual([]);
    } finally {
      db.close();
    }
  }
);

it("never promises intact counts once upload starts", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(f.issued());
  const attempt = run(f.rt, ["tools", "upload"]);
  await expect(attempt).rejects.toThrow("Counts may be missing");
  await expect(attempt).rejects.not.toThrow("did not drain");
  expect(f.requests).toHaveLength(1);
});
