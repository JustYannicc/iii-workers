// A download in which connect changed something is handed on saying so.
import assert from "node:assert/strict";

import { given } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, serve, waitFor } from "iii-effect";
import { test } from "vitest";

import { downloadAttachment } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { SETTINGS } from "./harness.ts";

const served = serve(...functions).pipe(Layer.provide(settings.of(SETTINGS)));
const attachment = {
  content_type: "image/png",
  content_url: "https://acme.zendesk.com/attachments/token/T0k3n?name=plan",
  id: 31,
};

test("a file says that something in it was changed, and only then", async () => {
  for (const blanked of [true, undefined] as const) {
    const events: unknown[] = [];
    const { run } = withConnect(
      served,
      ({ answer }) =>
        answer === "base64"
          ? {
              ...given({ blanked }),
              body: "aGk=",
              content_type: "image/png",
              status: 200,
            }
          : { body: { attachment }, status: 200 },
      {
        onEvent: (event) => {
          events.push(event);
        },
      }
    );
    // oxlint-disable-next-line no-await-in-loop -- one worker at a time
    const result = await run(call(downloadAttachment, { id: 31 }));
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.base64, "aGk=");
    assert.equal(result.success.blanked, blanked);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await Effect.runPromise(
      waitFor("what the wide event says of the file", () =>
        JSON.stringify(events).includes(`"file_changed":${blanked === true}`)
      )
    );
  }
});
