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
  setTheme,
  setTransition,
  sharePresentation,
  cropImage,
} from "../src/contracts.ts";
import { routesLive } from "../src/routes.ts";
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

await test("every function waiting for a route is served", () => {
  assert.equal(routesLive.length, ROUTES.length);
});

await test("their inputs are checked before anything is refused", async () => {
  const { run, sent } = slides();
  const results = [
    await run(
      call(cropImage, { object_id: "img1", presentation_id: "deck-work" })
    ),
    await run(
      call(cropImage, {
        left: 0.6,
        object_id: "img1",
        presentation_id: "deck-work",
        right: 0.5,
      })
    ),
    await run(
      call(sharePresentation, {
        presentation_id: "deck-work",
        role: "viewer",
        type: "user",
      })
    ),
    await run(
      call(sharePresentation, {
        email: "ada@example.com",
        presentation_id: "deck-work",
        role: "viewer",
        type: "anyone",
      })
    ),
    await run(call(setTheme, { presentation_id: "deck-work" })),
    await run(
      call(setTransition, {
        duration_seconds: 20,
        presentation_id: "deck-work",
        type: "fade",
      })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        !(result.failure instanceof NeedsAnotherRoute),
      JSON.stringify(result)
    );
  }
  assert.equal(sent.length, 0);
});
