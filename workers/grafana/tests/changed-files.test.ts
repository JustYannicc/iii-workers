// A picture in which connect changed something is handed on saying so.
import assert from "node:assert/strict";

import { given } from "connect/service";
import { call } from "iii-effect";
import { test } from "vitest";

import { renderDashboard } from "../src/contracts.ts";
import { grafana, ok } from "./harness.ts";

test("a picture says that something in it was changed, and only then", async () => {
  for (const blanked of [true, undefined] as const) {
    const { run } = grafana({
      "GET /api/frontend/settings": ok({ rendererAvailable: true }),
      "GET /render/d/api/_": {
        ...given({ blanked }),
        body: "iVBORw0KGgo=",
        status: 200,
      },
    });
    // oxlint-disable-next-line no-await-in-loop -- one Grafana at a time
    const result = await run(call(renderDashboard, { uid: "api" }));
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.blanked, blanked);
  }
});
