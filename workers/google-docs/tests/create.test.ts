// Making a document: google-drive's create makes the file, standing in here, so that only the account
// can open it; this worker's own API then reads its revision.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, StandInOptions } from "connect/testing";
import { Effect, Layer } from "effect";
import { createFile } from "google-drive/contracts";
import { call, CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";

import { createDocument } from "../src/contracts.ts";
import { functions } from "./fixture.ts";

/** What google-drive::files::create answers for the file it made. */
const made = (id: string, name: string) => ({
  created_at: "2026-12-24T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id,
  locked: false,
  mime_type: "application/vnd.google-apps.document",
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
  web_link: `https://docs.google.com/document/d/${id}/edit?usp=drivesdk`,
});

const REVISION: Answer = { body: { revisionId: "rev1" }, status: 200 };

/** The worker beside google-drive's create, with what Drive was asked to make. */
const making = (
  answer: Answer | ConnectFailure = REVISION,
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
    ...withConnect(Layer.mergeAll(functions(), drive), answer, options),
  };
};

test("a document is made by Drive, in the account Docs would use, and answered with its revision", async () => {
  const { asked, run, sent } = making();
  const result = await run(call(createDocument, { title: "Notes" }));
  // google-drive has a default account of its own, so the account is always named.
  assert.deepEqual(asked, [
    { account: "work", name: "Notes", type: "document" },
  ]);
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/documents/1New1",
      query: { fields: "revisionId" },
      service: "google-docs",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "1New1",
    revision_id: "rev1",
    title: "Notes",
    web_link: "https://docs.google.com/document/d/1New1/edit?usp=drivesdk",
  });
});

test("a document whose revision cannot be read is still answered, since it was made", async () => {
  const { run } = making({ body: {}, status: 503 });
  const result = await run(
    call(createDocument, { account: "personal", title: "Notes" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.document_id, "1New1");
  assert.equal(result.success.revision_id, null);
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
  const { run, sent } = withConnect(Layer.mergeAll(functions(), drive), {
    body: {},
    status: 200,
  });
  const result = await run(call(createDocument, { title: "Notes" }));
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

test("without Google Docs turned on, no file is made that it could not open", async () => {
  const { asked, run, sent } = making(
    new SignInRequired({
      account: "work",
      reason: "Google Docs is not turned on for this account yet.",
      service: "google",
      sign_in_url:
        "https://engine.example.com/connect/start?service=google-docs&account=work",
    }),
    { account: { services: ["google-drive"] } }
  );
  const result = await run(call(createDocument, { title: "Notes" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.match(
    result.failure.sign_in_url,
    /service=google-docs&account=work$/u
  );
  assert.deepEqual(asked, []);
  assert.equal(sent.length, 1);
});

test("with google-drive not running, it says that and makes nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(call(createDocument, { title: "Notes" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
  assert.deepEqual(sent, []);
});

test("when google-drive stops in the middle, the document may be there, and it says to look", async () => {
  const { run } = making(REVISION, {
    // The file is made, and the worker is gone before it can say so.
    intercept: ({ functionId }, proceed) =>
      functionId === createFile.id
        ? Effect.andThen(
            proceed,
            Effect.fail(
              new CallFailed({
                code: "invocation_stopped",
                functionId,
                message: "stopped",
              })
            )
          )
        : proceed,
  });
  const result = await run(call(createDocument, { title: "Notes" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
  );
  assert.match(result.failure.message, /look before sending it again/u);
});
