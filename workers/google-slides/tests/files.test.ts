// A presentation as a file in Drive: each function checks the file is a Google Slides
// presentation, then calls the google-drive worker's function, which stands in here and records
// what it was asked. Google's own API is never asked.
import assert from "node:assert/strict";

import { AnswerTooLarge, given, ServiceRefused } from "connect/service";
import { withConnect } from "connect/testing";
import { QuestionOpen } from "connect/tool-contract";
import { Effect, Layer } from "effect";
import {
  copyFile,
  downloadFile,
  getFile,
  createFile,
  readFile,
  updateFile,
} from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  copyPresentation,
  createPresentation,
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
const drive = (mimeType = DETAILS.mime_type, blanked?: true) => {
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
          before: {},
          name: input.name ?? DETAILS.name,
          restorable_until:
            input.trashed === true ? "2027-01-23T09:00:00.000Z" : null,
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
    implement(downloadFile, (input) =>
      Effect.sync(() => {
        asked.push({ id: downloadFile.id, input });
        return {
          ...given({ blanked }),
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
          ...given({ blanked }),
          format: "text" as const,
          id: "deck1",
          mime_type: DETAILS.mime_type,
          name: DETAILS.name,
          next_char: null,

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

test("rename, copy and trash go to Drive's update and copy with the presentation's id", async () => {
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
  assert.ok(renamed._tag === "Success");
  assert.deepEqual(renamed.success, {
    before: { title: "Quarterly review" },
    presentation_id: "deck1",
    title: "Q4",
  });
  assert.ok(copied._tag === "Success");
  assert.deepEqual(copied.success, {
    edit_link: "https://docs.google.com/presentation/d/deck2/edit",
    presentation_id: "deck2",
  });
  assert.ok(trashed._tag === "Success" && trashed.success.trashed);
  assert.equal(trashed.success.restorable_until, "2027-01-23T09:00:00.000Z");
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

test("sharing is left to google-drive's function, which asks the person, and nothing is sent", async () => {
  const { changes, run, sent } = drive();
  const refused = await run(
    call(sharePresentation, {
      email: "ada@example.com",
      presentation_id: "deck1",
      role: "editor",
      type: "user",
    })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NeedsAnotherRoute
  );
  assert.match(refused.failure.route, /^google-drive::permissions::create/u);
  assert.deepEqual(changes(), []);
  assert.equal(sent.length, 0);
});

test("an export in which something was changed on the way is handed on saying so", async () => {
  for (const blanked of [true, undefined] as const) {
    for (const format of ["pptx", "pdf", "txt"] as const) {
      const { run } = drive(DETAILS.mime_type, blanked);
      // oxlint-disable-next-line no-await-in-loop -- one Drive at a time
      const result = await run(
        call(exportPresentation, { format, presentation_id: "deck1" })
      );
      assert.ok(result._tag === "Success", String(result));
      assert.equal(result.success.blanked, blanked);
    }
  }
});

test("export downloads PowerPoint or PDF, reads text, and refuses ODP with its route", async () => {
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

test("a file that is not a Google Slides presentation is refused before anything changes", async () => {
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

test("google-drive not running is ServiceUnavailable, not a crash", async () => {
  const served = functions.pipe(Layer.provide(settings.of({ ...DEFAULTS })));
  const { run } = withConnect(served, { body: {}, status: 500 });
  const result = await run(
    call(renamePresentation, { presentation_id: "deck1", title: "x" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceUnavailable");
});

test("google-drive's own failures reach the caller as they are; a shortcut is named; long text is refused", async () => {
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
        next_char: null,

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

test("Drive questions reach reads unchanged and writes stop before a request", async () => {
  const question = new QuestionOpen({
    number: "q_0123456789abcdef0123456789abcdef",
    service: "Google Drive",
  });
  const asked: string[] = [];
  const stands = serve(
    implement(getFile, () => {
      asked.push(getFile.id);
      return Effect.fail(question);
    }),
    implement(createFile, () => {
      asked.push(createFile.id);
      return Effect.succeed(DETAILS);
    })
  );
  const { run, sent } = withConnect(
    Layer.mergeAll(
      functions.pipe(Layer.provide(settings.of({ ...DEFAULTS }))),
      stands
    ),
    { body: {}, status: 500 },
    { account: { agents_use: "tools" } }
  );
  const file = { account: "work", presentation_id: DETAILS.id };
  const changed = await run(call(trashPresentation, file));
  const created = await run(call(createPresentation, { title: "Notes" }));
  for (const result of [changed, created]) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "ServiceRefused"
    );
    assert.match(result.failure.message, /Google's tools/u);
  }
  assert.deepEqual(asked, []);
  const exported = await run(
    call(exportPresentation, { ...file, format: "txt" })
  );
  assert.ok(exported._tag === "Failure");
  assert.deepEqual(exported.failure, question);
  assert.deepEqual(asked, [getFile.id]);
  assert.deepEqual(sent, []);
});
