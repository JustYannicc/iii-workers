// A download in which connect changed something is handed on saying so.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { given } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import { downloadAttachment } from "../src/contracts.ts";
import { served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};
const functions = served.pipe(
  Layer.provide(
    Layer.mergeAll(
      settings.of({
        default_site: "",
        due_limit: 1000,
        event_accounts: [],
        event_attempts: 5,
        page_size: 25,
        console_changes: false,
        poll_seconds: 60,
        watch_seconds: 60,
      }),
      Layer.succeed(
        SiteLookup,
        SiteLookup.of({
          list: () => Effect.succeed([SITE]),
          resolve: () => Effect.succeed({ account: "work", site: SITE }),
        })
      ),
      Layer.succeed(
        TenantLookup,
        TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
      )
    )
  )
);

test("a file says that something in it was changed, and only then", async () => {
  for (const blanked of [true, undefined] as const) {
    const events: unknown[] = [];
    const { run } = withConnect(
      functions,
      ({ answer }) =>
        answer === "base64"
          ? {
              ...given({ blanked }),
              body: "aGk=",
              content_type: "image/png",
              status: 200,
            }
          : { body: { filename: "plan.png", id: "10" }, status: 200 },
      {
        onEvent: (event) => {
          events.push(event);
        },
      }
    );
    // oxlint-disable-next-line no-await-in-loop -- one worker at a time
    const result = await run(call(downloadAttachment, { id: "10" }));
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
