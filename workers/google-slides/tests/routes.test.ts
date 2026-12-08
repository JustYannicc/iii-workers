// What Google's Slides API does not offer: each such function refuses with NeedsAnotherRoute,
// naming the route planned for it, and asks Google nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  BROWSER,
  createChart,
  DRIVE,
  exportPresentation,
  NeedsAnotherRoute,
  PLANNED,
  ROUTES,
  setTransition,
} from "../src/contracts.ts";
import { slides } from "./harness.ts";

await test("every function waiting for a route has its capability and route named", () => {
  assert.equal(PLANNED.size, ROUTES.length);
  for (const contract of ROUTES) {
    const planned = PLANNED.get(contract.id);
    assert.ok(planned !== undefined && planned.route !== "", contract.id);
  }
});

await test("a capability Google's API lacks fails with NeedsAnotherRoute and sends nothing", async () => {
  const { run, sent } = slides();
  const transition = await run(
    call(setTransition, { presentation_id: "deck-work", type: "fade" })
  );
  const exported = await run(
    call(exportPresentation, { format: "pdf", presentation_id: "deck-work" })
  );
  const chart = await run(
    call(createChart, {
      chart_id: 1,
      page_id: "p",
      presentation_id: "deck-work",
      spreadsheet_id: "s1",
    })
  );
  assert.ok(
    transition._tag === "Failure" &&
      transition.failure instanceof NeedsAnotherRoute
  );
  assert.equal(transition.failure.route, BROWSER);
  assert.match(
    transition.failure.message,
    /does not offer slide transitions; planned route/u
  );
  assert.ok(
    exported._tag === "Failure" && exported.failure instanceof NeedsAnotherRoute
  );
  assert.ok(exported.failure.route.startsWith(DRIVE));
  assert.ok(
    chart._tag === "Failure" && chart.failure instanceof NeedsAnotherRoute
  );
  assert.match(chart.failure.route, /spreadsheets\.readonly/u);
  assert.equal(sent.length, 0);
});
