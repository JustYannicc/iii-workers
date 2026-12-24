// Making a presentation: google-drive's create makes the file, standing in here, so that only the account
// can open it; this worker's own API then reads it and its first slide.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { UnexpectedAnswer } from "connect/service";
import { withConnect } from "connect/testing";
import type {
  Answer,
  ConnectFailure,
  Sent,
  StandInOptions,
} from "connect/testing";
import { Effect, Layer } from "effect";
import { createFile } from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import { createPresentation } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { DEFAULTS, settings } from "../src/settings.ts";
import { google } from "./harness.ts";

const served = functions.pipe(Layer.provide(settings.of(DEFAULTS)));

/** What google-drive::files::create answers for the file it made. */
const made = (id: string, name: string) => ({
  created_at: "2026-12-24T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id,
  locked: false,
  mime_type: "application/vnd.google-apps.presentation",
  modified_at: "2026-12-24T09:00:00Z",
  name,
  owned_by_me: true,
  parents: ["root"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: `https://docs.google.com/presentation/d/${id}/edit?usp=drivesdk`,
});

/** The worker beside google-drive's create, with what Drive was asked to make. */
const making = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer) = google,
  options: StandInOptions = {}
) => {
  const asked: (typeof createFile.input.Type)[] = [];
  const drive = serve(
    implement(createFile, (input) =>
      Effect.sync(() => {
        asked.push(input);
        return made("1New1", input.name);
      })
    )
  );
  return {
    asked,
    ...withConnect(Layer.mergeAll(served, drive), answer, options),
  };
};

test("a presentation is made by Drive, in the account Slides would use, and answers its first slide", async () => {
  const { asked, run, sent } = making();
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.deepEqual(asked, [
    { account: "work", name: "Board review", type: "presentation" },
  ]);
  assert.deepEqual(
    sent.map(({ account, method, path }) => ({ account, method, path })),
    [{ account: "work", method: "GET", path: "/v1/presentations/1New1" }]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    edit_link: "https://docs.google.com/presentation/d/1New1/edit",
    presentation_id: "1New1",
    revision_id: "rev1",
    slide_ids: ["p"],
  });
});

test("a presentation Drive made without a slide gets its title slide", async () => {
  const { run, sent } = making(({ method }) =>
    method === "GET"
      ? { body: { presentationId: "1New1", revisionId: "rev1" }, status: 200 }
      : {
          body: {
            presentationId: "1New1",
            replies: [{ createSlide: { objectId: "s1" } }],
            writeControl: { requiredRevisionId: "rev2" },
          },
          status: 200,
        }
  );
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.deepEqual(sent[1]?.body, {
    requests: [
      {
        createSlide: { slideLayoutReference: { predefinedLayout: "TITLE" } },
      },
    ],
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.slide_ids, ["s1"]);
  assert.equal(result.success.revision_id, "rev2");
});

test("a presentation that cannot be read back is named, so it is not made twice", async () => {
  const { run } = making({ body: {}, status: 503 });
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(result.failure.reason, /was made \(1New1\)/u);
});

test("without Drive turned on, it says so with the link that turns it on, and makes nothing", async () => {
  const drive = serve(
    implement(createFile, ({ account = "none" }) =>
      Effect.fail(
        new SignInRequired({
          account,
          reason: "Google Drive is not turned on for this account yet.",
          service: "Google Drive",
          sign_in_url:
            "https://engine.example.com/connect/start?service=google-drive",
        })
      )
    )
  );
  const { run, sent } = withConnect(Layer.mergeAll(served, drive), {
    body: {},
    status: 200,
  });
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(
    result.failure.reason,
    "Google Drive is not turned on for this account yet."
  );
  assert.match(result.failure.sign_in_url, /service=google-drive$/u);
  assert.deepEqual(sent, []);
});

test("without Google Slides turned on, no file is made that it could not open", async () => {
  const { asked, run, sent } = making(
    new SignInRequired({
      account: "work",
      reason: "Google Slides is not turned on for this account yet.",
      service: "google",
      sign_in_url:
        "https://engine.example.com/connect/start?service=google-slides&account=work",
    }),
    { account: { services: ["google-drive"] } }
  );
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.match(
    result.failure.sign_in_url,
    /service=google-slides&account=work$/u
  );
  assert.deepEqual(asked, []);
  assert.equal(sent.length, 1);
});

test("with google-drive not running, it says that and makes nothing", async () => {
  const { run, sent } = withConnect(served, { body: {}, status: 200 });
  const result = await run(call(createPresentation, { title: "Board review" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
  assert.deepEqual(sent, []);
});
