// Watches against the fake: one per account and event type on a form, renewed for seven days, deleted.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  createWatch,
  deleteWatch,
  listWatches,
  renewWatch,
  ServiceRefused,
} from "../src/contracts.ts";
import { forms } from "./harness.ts";

const TOPIC = "projects/example-project/topics/form-events";

await test("a watch is made on a topic, listed, renewed and deleted", async () => {
  const { run, sent } = forms();
  const base = { account: "w", form_id: "w-party" };
  const made = await run(
    call(createWatch, {
      ...base,
      event_type: "responses",
      topic: TOPIC,
      watch_id: "answers-1",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    watch: { eventType: "RESPONSES", target: { topic: { topicName: TOPIC } } },
    watchId: "answers-1",
  });
  assert.ok(made._tag === "Success");
  assert.equal(made.success.id, "answers-1");
  assert.equal(made.success.event_type, "responses");
  assert.equal(made.success.topic, TOPIC);
  assert.equal(made.success.state, "ACTIVE");
  assert.equal(made.success.error, null);
  // One watch per account and event type on a form.
  const again = await run(
    call(createWatch, { ...base, event_type: "responses", topic: TOPIC })
  );
  assert.ok(
    again._tag === "Failure" && again.failure instanceof ServiceRefused
  );
  const listed = await run(call(listWatches, base));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(
    listed.success.watches.map((each) => each.id),
    ["answers-1"]
  );
  const renewed = await run(
    call(renewWatch, { ...base, watch_id: "answers-1" })
  );
  assert.ok(renewed._tag === "Success");
  const deleted = await run(
    call(deleteWatch, { ...base, watch_id: "answers-1" })
  );
  assert.ok(deleted._tag === "Success" && deleted.success.deleted);
  const gone = await run(call(renewWatch, { ...base, watch_id: "answers-1" }));
  assert.ok(gone._tag === "Failure" && gone.failure instanceof ServiceRefused);
  assert.deepEqual(
    sent.map((each) => [each.method, each.path]),
    [
      ["POST", "/v1/forms/w-party/watches"],
      ["POST", "/v1/forms/w-party/watches"],
      ["GET", "/v1/forms/w-party/watches"],
      ["POST", "/v1/forms/w-party/watches/answers-1:renew"],
      ["DELETE", "/v1/forms/w-party/watches/answers-1"],
      ["POST", "/v1/forms/w-party/watches/answers-1:renew"],
    ]
  );
});

await test("a topic that is not a full Pub/Sub name, or a watch id Google would refuse, is refused before anything is sent", async () => {
  const { run, sent } = forms();
  const results = [
    await run(
      call(createWatch, {
        event_type: "schema",
        form_id: "f1",
        topic: "form-events",
      })
    ),
    await run(
      call(createWatch, {
        event_type: "schema",
        form_id: "f1",
        topic: TOPIC,
        watch_id: "Bad_Id",
      })
    ),
    await run(call(deleteWatch, { form_id: "f1", watch_id: "../x" })),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});
