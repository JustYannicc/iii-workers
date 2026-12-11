import assert from "node:assert/strict";
import { test } from "node:test";

import { foreignIds } from "./worker-ui.ts";

await test("a page's own ids and its browser handlers pass; another worker's id is named, a mention in a sentence is not", () => {
  const bundle = `
    call("sample-service::items::list");
    on("iii::sample-ui::events");
    on(\`iii-effect-ui::changed::\${id}\`);
    const request = { id: "connect::request", description: "Sends a request through connect::accounts::get." };
  `;
  // The id in the description's sentence is prose; the contract's own id is not.
  assert.deepEqual(foreignIds(bundle, "sample-service"), ["connect::request"]);
  assert.deepEqual(foreignIds('call("greeter::greet")', "greeter"), []);
});

await test("an id with capitals after its namespace is caught; one built while the page runs is not", () => {
  assert.deepEqual(foreignIds('call("connect::Request")', "sample-service"), [
    "connect::Request",
  ]);
  // The documented limit: what the bundle spells only at run time is not in its text.
  assert.deepEqual(
    foreignIds(
      `call(\`connect::\${verb}\`); call(["connect", "request"].join("::"));`,
      "sample-service"
    ),
    []
  );
});
