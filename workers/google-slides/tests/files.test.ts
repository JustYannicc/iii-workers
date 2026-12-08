// A presentation as a file in Drive: each function checks the file is a Google Slides
// presentation, then calls the google-drive worker's function, which stands in here and records
// what it was asked. Google's own API is never asked.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import {
  copyFile,
  createPermission,
  downloadFile,
  getFile,
  readFile,
  updateFile,
} from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { AnswerTooLarge, ServiceRefused } from "signalbox-connect/service";
import { withConnect } from "signalbox-connect/testing";

import {
  copyPresentation,
  exportPresentation,
  NeedsAnotherRoute,
  renamePresentation,
  sharePresentation,
  trashPresentation,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { DEFAULTS, settings } from "../src/settings.ts";

// A Google Slides presentation as google-drive::files::get answers it.
const DETAILS = {
  created_at: "2026-12-01T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id: "deck1",
  locked: false,
  mime_type: "application/vnd.google-apps.presentation",
  modified_at: "2026-12-08T09:00:00Z",
  name: "Quarterly review",
  owned_by_me: true,
  parents: ["folderA"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: "https://docs.google.com/presentation/d/deck1/edit",
};

/** The google-drive functions these call, standing in, with what each was asked. */
const drive = (mimeType = DETAILS.mime_type) => {
  const asked: { id: string; input: unknown }[] = [];
  const stands = serve(
    implement(getFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: getFile.id, input });
        return { ...DETAILS, mime_type: mimeType };
      })
    ),
    implement(updateFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: updateFile.id, input });
        return {
          ...DETAILS,
          name: input.name ?? DETAILS.name,
          trashed: input.trashed ?? false,
        };
      })
    ),
    implement(copyFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: copyFile.id, input });
        return { ...DETAILS, id: "deck2", web_link: null };
      })
    ),
    implement(createPermission, (input) =>
      Effect.sync(() => {
        asked.push({ id: createPermission.id, input });
        return {
          allow_discovery: null,
          display_name: null,
          domain: input.domain ?? null,
          email: input.email ?? null,
          expires_at: null,
          id: "perm1",
          pending_owner: false,
          role: input.role,
          type: input.type,
        };
      })
    ),
    implement(downloadFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: downloadFile.id, input });
        return {
          base64: "UEsDBA==",
          id: "deck1",
          mime_type:
            input.as === "office"
              ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
              : "application/pdf",
          // Drive names an export as the file, without the format's extension.
          name: DETAILS.name,
          size: 4,
        };
      })
    ),
    implement(readFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: readFile.id, input });
        return {
          format: "text" as const,
          id: "deck1",
          mime_type: DETAILS.mime_type,
          name: DETAILS.name,
          text: "Quarterly review\nRevenue up",
          truncated: false,
        };
      })
    )
  );
  const served = functions.pipe(Layer.provide(settings.of({ ...DEFAULTS })));
  const { run, sent } = withConnect(Layer.mergeAll(served, stands), {
    body: {},
    status: 500,
  });
  const changes = () => asked.filter((each) => each.id !== getFile.id);
  return { changes, run, sent };
};

await test("rename, copy and trash go to Drive's update and copy with the presentation's id", async () => {
  const { changes, run, sent } = drive();
  const renamed = await run(
    call(renamePresentation, {
      account: "work",
      presentation_id: "deck1",
      title: "Q4",
    })
  );
  const copied = await run(
    call(copyPresentation, { folder_id: "folderB", presentation_id: "deck1" })
  );
  const trashed = await run(
    call(trashPresentation, { presentation_id: "deck1" })
  );
  assert.ok(renamed._tag === "Success" && renamed.success.title === "Q4");
  assert.ok(copied._tag === "Success");
  assert.deepEqual(copied.success, {
    edit_link: "https://docs.google.com/presentation/d/deck2/edit",
    presentation_id: "deck2",
  });
  assert.ok(trashed._tag === "Success" && trashed.success.trashed);
  assert.deepEqual(changes(), [
    { id: updateFile.id, input: { account: "work", id: "deck1", name: "Q4" } },
    {
      id: copyFile.id,
      input: { account: "work", id: "deck1", parent_id: "folderB" },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "deck1", trashed: true },
    },
  ]);
  assert.equal(sent.length, 0);
});

await test("sharing names Drive's role for viewer, commenter and editor", async () => {
  const { changes, run } = drive();
  const shared = await run(
    call(sharePresentation, {
      email: "ada@example.com",
      presentation_id: "deck1",
      role: "editor",
      type: "user",
    })
  );
  const anyone = await run(
    call(sharePresentation, {
      presentation_id: "deck1",
      role: "viewer",
      type: "anyone",
    })
  );
  assert.ok(shared._tag === "Success" && anyone._tag === "Success");
  assert.deepEqual(
    changes().map((each) => each.input),
    [
      {
        account: "work",
        email: "ada@example.com",
        file_id: "deck1",
        role: "writer",
        type: "user",
      },
      { account: "work", file_id: "deck1", role: "reader", type: "anyone" },
    ]
  );
});

await test("export downloads PowerPoint or PDF, reads text, and refuses ODP with its route", async () => {
  const { changes, run } = drive();
  const pptx = await run(
    call(exportPresentation, { format: "pptx", presentation_id: "deck1" })
  );
  const pdf = await run(
    call(exportPresentation, { format: "pdf", presentation_id: "deck1" })
  );
  const text = await run(
    call(exportPresentation, { format: "txt", presentation_id: "deck1" })
  );
  const odp = await run(
    call(exportPresentation, { format: "odp", presentation_id: "deck1" })
  );
  assert.ok(
    pptx._tag === "Success" && pdf._tag === "Success" && text._tag === "Success"
  );
  assert.equal(pptx.success.file_name, "Quarterly review.pptx");
  assert.equal(pdf.success.file_name, "Quarterly review.pdf");
  assert.equal(pdf.success.content_type, "application/pdf");
  assert.equal(
    Buffer.from(text.success.base64, "base64").toString("utf-8"),
    "Quarterly review\nRevenue up"
  );
  assert.equal(text.success.file_name, "Quarterly review.txt");
  assert.ok(odp._tag === "Failure" && odp.failure instanceof NeedsAnotherRoute);
  assert.deepEqual(
    changes().map((each) => [each.id, each.input]),
    [
      [downloadFile.id, { account: "work", as: "office", id: "deck1" }],
      [downloadFile.id, { account: "work", as: "pdf", id: "deck1" }],
      [readFile.id, { account: "work", id: "deck1", max_chars: 2_000_000 }],
    ]
  );
});

await test("a file that is not a Google Slides presentation is refused before anything changes", async () => {
  const { changes, run } = drive(
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );
  const result = await run(
    call(trashPresentation, { presentation_id: "upload1" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /not a Google Slides presentation/u);
  assert.deepEqual(changes(), []);
});

await test("google-drive not running is ServiceUnavailable, not a crash", async () => {
  const served = functions.pipe(Layer.provide(settings.of({ ...DEFAULTS })));
  const { run } = withConnect(served, { body: {}, status: 500 });
  const result = await run(
    call(renamePresentation, { presentation_id: "deck1", title: "x" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceUnavailable");
});

await test("google-drive's own failures reach the caller as they are; a shortcut is named; long text is refused", async () => {
  const stands = serve(
    implement(getFile, (input) =>
      Effect.sync(() =>
        input.id === "short1"
          ? {
              ...DETAILS,
              id: "short1",
              mime_type: "application/vnd.google-apps.shortcut",
              shortcut_to: "deck1",
            }
          : DETAILS
      )
    ),
    implement(downloadFile, () =>
      Effect.fail(
        new AnswerTooLarge({
          bytes: 40_000_000,
          most: 10_485_760,
          service: "google-drive",
        })
      )
    ),
    implement(readFile, () =>
      Effect.succeed({
        format: "text" as const,
        id: "deck1",
        mime_type: DETAILS.mime_type,
        name: DETAILS.name,
        text: "x",
        truncated: true,
      })
    )
  );
  const served = functions.pipe(Layer.provide(settings.of({ ...DEFAULTS })));
  const { run } = withConnect(Layer.mergeAll(served, stands), {
    body: {},
    status: 500,
  });
  const big = await run(
    call(exportPresentation, {
      account: "work",
      format: "pdf",
      presentation_id: "deck1",
    })
  );
  const long = await run(
    call(exportPresentation, { format: "txt", presentation_id: "deck1" })
  );
  const shortcut = await run(
    call(renamePresentation, { presentation_id: "short1", title: "x" })
  );
  assert.ok(big._tag === "Failure" && big.failure instanceof AnswerTooLarge);
  assert.ok(long._tag === "Failure" && long.failure instanceof ServiceRefused);
  assert.match(long.failure.message, /2000000 characters/u);
  assert.ok(
    shortcut._tag === "Failure" && shortcut.failure instanceof ServiceRefused
  );
  assert.match(
    shortcut.failure.message,
    /shortcut: call again with the file it points to, deck1/u
  );
});
