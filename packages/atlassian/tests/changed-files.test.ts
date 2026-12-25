// A generated function that answers with a file says when connect changed something in it, and its
// contract has the field.
import assert from "node:assert/strict";

import { BLANKED } from "connect/service-contract";
import { withConnect } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, serve, waitFor } from "iii-effect";
import { test } from "vitest";

import { apiFunctions } from "../src/index.ts";
import { tables } from "../src/tables.ts";

const answered = async (blanked?: true) => {
  const table = {
    ...tables.jira,
    operations: tables.jira.operations.filter(
      ({ name }) => name === "get-attachment-thumbnail"
    ),
  };
  const file = { base64: "aGk=", content_type: "image/png" };
  const [thumbnail] = apiFunctions({
    at: () =>
      Effect.succeed({
        download: () =>
          Effect.succeed(blanked === undefined ? file : { ...file, blanked }),
        root: "/ex/jira/cloud-1",
        send: () => Effect.succeed(null),
      }),
    failure: Schema.Never,
    table,
  });
  assert.ok(thumbnail);
  const events: unknown[] = [];
  const { run } = withConnect(
    serve(thumbnail),
    { body: null, status: 200 },
    {
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  const result = await run(call(thumbnail.spec, { id: "10" }));
  assert.ok(result._tag === "Success", String(result));
  await Effect.runPromise(
    waitFor("what the wide event says of the file", () =>
      JSON.stringify(events).includes(`"file_changed":${blanked === true}`)
    )
  );
  return { answer: result.success, spec: thumbnail.spec };
};

test("a file in which something was changed is handed on saying so", async () => {
  // One after the other: every worker of a process writes its events to one place.
  const changed = await answered(true);
  const whole = await answered();
  assert.deepEqual(changed.answer, {
    base64: "aGk=",
    blanked: true,
    content_type: "image/png",
  });
  assert.deepEqual(whole.answer, { base64: "aGk=", content_type: "image/png" });
  const { schema } = Schema.toJsonSchemaDocument(changed.spec.output);
  assert.ok(JSON.stringify(schema).includes(JSON.stringify(BLANKED)));
});
