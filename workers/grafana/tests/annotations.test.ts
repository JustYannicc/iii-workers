// Annotations, read and written.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { createAnnotation, listAnnotations } from "../src/contracts.ts";
import { gated, once } from "./gate.ts";
import { grafana, ok } from "./harness.ts";

test("annotations are listed without Grafana's blanks: no panel, no end, no dashboard", async () => {
  const { run, sent } = grafana({
    "GET /api/annotations": ok([
      {
        alertId: 0,
        avatarUrl: "/avatar/x",
        dashboardUID: "api",
        email: "dropped@example.com",
        id: 1,
        login: "deployer",
        panelId: 3,
        tags: ["deploy"],
        text: "v2.4.0",
        time: 1000,
        timeEnd: 5000,
      },
      {
        dashboardUID: "",
        id: 2,
        panelId: 0,
        tags: null,
        text: "incident",
        time: 2000,
        timeEnd: 2000,
      },
    ]),
  });
  const result = await run(
    call(listAnnotations, { from: 500, limit: 2, tag: "deploy", to: 10_000 })
  );
  assert.deepEqual(sent[0]?.query, {
    from: "500",
    limit: "2",
    tags: "deploy",
    to: "10000",
    type: "annotation",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, true);
  assert.equal(result.success.oldest, 1000);
  assert.deepEqual(result.success.annotations, [
    {
      dashboardUid: "api",
      id: 1,
      login: "deployer",
      panelId: 3,
      tags: ["deploy"],
      text: "v2.4.0",
      time: 1000,
      timeEnd: 5000,
    },
    { id: 2, tags: [], text: "incident", time: 2000 },
  ]);
});

test("an annotation is written at the time given, with only the fields given", async () => {
  const { run, sent } = grafana(
    {
      "POST /api/annotations": ok({ id: 42, message: "Annotation added" }),
    },
    gated
  );
  const result = await run(
    once(createAnnotation, { tags: ["deploy"], text: "v2.5.0", time: 1234 })
  );
  assert.deepEqual(sent[0]?.body, {
    tags: ["deploy"],
    text: "v2.5.0",
    time: 1234,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: 42 });
});

test("one end of a range alone is made whole, as Grafana filters only on both", async () => {
  const { run, sent } = grafana({ "GET /api/annotations": ok([]) });
  const before = Date.now();
  await run(call(listAnnotations, { from: 500 }));
  await run(call(listAnnotations, { to: 9000 }));
  await run(call(listAnnotations, {}));
  const to = Number(sent[0]?.query?.to);
  assert.equal(sent[0]?.query?.from, "500");
  assert.ok(to >= before && to <= Date.now());
  assert.equal(sent[1]?.query?.from, "1");
  assert.equal(sent[1]?.query?.to, "9000");
  assert.deepEqual(sent[2]?.query, { limit: "100", type: "annotation" });
});
