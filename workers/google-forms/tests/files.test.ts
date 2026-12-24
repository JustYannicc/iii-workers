// A form as a file in Drive: each function checks the file is a Google Form, then calls the
// google-drive worker's function, which stands in here and records what it was asked.
import assert from "node:assert/strict";

import { ServiceRefused } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { copyFile, getFile, updateFile } from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  copyForm,
  NeedsAnotherRoute,
  renameForm,
  shareForm,
  trashForm,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";

// A Google Form as google-drive::files::get answers it.
const DETAILS = {
  created_at: "2026-12-01T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id: "form1",
  locked: false,
  mime_type: "application/vnd.google-apps.form",
  modified_at: "2026-12-08T09:00:00Z",
  name: "Summer party",
  owned_by_me: true,
  parents: ["folderA"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: "https://docs.google.com/forms/d/form1/edit",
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
        return {
          ...DETAILS,
          id: "form2",
          web_link: "https://docs.google.com/forms/d/form2/edit",
        };
      })
    )
  );
  // Google's own API is never asked: everything goes through google-drive.
  const { run, sent } = withConnect(Layer.mergeAll(functions, stands), {
    body: {},
    status: 500,
  });
  const changes = () => asked.filter((each) => each.id !== getFile.id);
  return { asked, changes, run, sent };
};

test("copy, rename and trash go to Drive's copy and update with the form's id", async () => {
  const { changes, run, sent } = drive();
  const copied = await run(
    call(copyForm, {
      account: "work",
      folder_id: "folderB",
      id: "form1",
      name: "Party 2027",
    })
  );
  const renamed = await run(
    call(renameForm, { account: "work", id: "form1", name: "Party" })
  );
  const trashed = await run(call(trashForm, { id: "form1" }));
  const restored = await run(call(trashForm, { id: "form1", restore: true }));
  assert.ok(copied._tag === "Success");
  assert.deepEqual(copied.success, {
    edit_link: "https://docs.google.com/forms/d/form2/edit",
    id: "form2",
  });
  assert.ok(renamed._tag === "Success" && renamed.success.name === "Party");
  assert.ok(trashed._tag === "Success" && trashed.success.trashed);
  assert.ok(restored._tag === "Success" && !restored.success.trashed);
  assert.deepEqual(changes(), [
    {
      id: copyFile.id,
      input: {
        account: "work",
        id: "form1",
        name: "Party 2027",
        parent_id: "folderB",
      },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "form1", name: "Party" },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "form1", trashed: true },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "form1", trashed: false },
    },
  ]);
  assert.equal(sent.length, 0);
});

test("sharing is left to google-drive's function, which asks the person, and nothing is sent", async () => {
  const { asked, run, sent } = drive();
  for (const input of [
    { email: "ada@example.com", id: "form1", role: "editor", type: "user" },
    { id: "form1", role: "responder", type: "anyone" },
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in, in order.
    const refused = await run(call(shareForm, input));
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof NeedsAnotherRoute
    );
    assert.match(refused.failure.route, /^google-drive::permissions::create/u);
  }
  assert.deepEqual(asked, []);
  assert.equal(sent.length, 0);
});

test("a file that is not a Google Form is refused before anything changes", async () => {
  const { changes, run } = drive("application/vnd.google-apps.document");
  const result = await run(call(renameForm, { id: "doc1", name: "x" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /not a Google Form/u);
  assert.deepEqual(changes(), []);
});

test("google-drive not running is ServiceUnavailable, not a crash", async () => {
  const { run } = withConnect(functions, { body: {}, status: 500 });
  const result = await run(call(trashForm, { id: "form1" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceUnavailable");
});
