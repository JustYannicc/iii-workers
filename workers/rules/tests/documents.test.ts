// Which documents rules::check stops an agent at before it writes into them.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { fileReaders, ReadFailure } from "google-drive/contracts";
import { eventText } from "iii-effect";
import { test } from "vitest";

import { person, OWN, withRules, PACKED, FETCH, APPEND } from "./stand-ins.ts";
import type { Readers, World } from "./stand-ins.ts";

const writing = async (
  readersOf: Readers,
  world: World = {},
  function_id = APPEND
) => {
  const { asked, events, value } = await withRules(
    { documents: { d1: readersOf }, ...world },
    (ask) =>
      ask(function_id, {
        account: "work",
        document_id: "d1",
        text: "SECRETWORDS",
      })
  );
  return { asked, events, said: value };
};

test("the person's own documents and ones edited before run", async () => {
  const cases: readonly Readers[] = [
    OWN,
    { ...OWN, edited_by_me: true, owned_by_me: false },
    { ...OWN, drive_member: true, edited_by_me: true, owned_by_me: false },
  ];
  await Promise.all(
    cases.map(async (each) => {
      const { asked, said } = await writing(each);
      assert.equal(said.decision, "allow", JSON.stringify(each));
      assert.deepEqual(asked, ["work/d1"]);
    })
  );
});

test("a stranger's document, one open to anyone, and one Google says nothing of ask, by name", async () => {
  const stranger = { ...OWN, name: "Bud\u202Eget", owned_by_me: false };
  const cases: readonly [Readers, RegExp][] = [
    [
      stranger,
      /^"Budget": this document is not yours.*may write in this document without asking$/u,
    ],
    [{ ...OWN, anyone: true }, /^"Plan": strangers can read this document/u],
    [
      { ...OWN, anyone: true, edited_by_me: true },
      /^"Plan": strangers can read this document/u,
    ],
    [{ ...OWN, anyone: null }, /^"Plan": Google does not say/u],
    // Anybody can add an account to a shared drive of theirs.
    [{ ...stranger, drive_member: true }, /^"Budget": this document is not/u],
  ];
  await Promise.all(
    cases.map(async ([each, why]) => {
      const { events, said } = await writing(each);
      assert.equal(said.decision, "needs_approval");
      assert.equal(said.rule_id, "outside-documents");
      assert.match(said.reason ?? "", why);
      // Neither the document's name nor what would be written reaches an event.
      assert.doesNotMatch(eventText(events), /Plan|Budget|Bud|SECRETWORDS/u);
    })
  );
});

test("Google Drive away asks; reading a stranger's document does not", async () => {
  const away = await writing(OWN, { away: fileReaders.id });
  assert.equal(away.said.decision, "needs_approval");
  const read = "google-docs::documents::get";
  const { asked, said } = await writing(
    { ...OWN, owned_by_me: false },
    { reads: [read] },
    read
  );
  assert.equal(said.decision, "allow");
  assert.deepEqual(asked, []);
});

test("an image put into the person's own document by a packed address asks", async () => {
  await withRules(
    { chats: { s1: { entries: [person("add a picture")] } } },
    (ask) =>
      Effect.gen(function* both() {
        const image = "google-docs::images::insert";
        const packed = yield* ask(image, { document_id: "d1", uri: PACKED });
        assert.equal(packed.decision, "needs_approval");
        assert.equal(packed.rule_id, "made-up-addresses");
        const plain = yield* ask(image, {
          document_id: "d1",
          uri: "https://example.com/cat.png",
        });
        assert.equal(plain.decision, "allow");
      })
  );
});

test("who reads a document is asked at every edit: it can be opened up in between", async () => {
  const documents = { d1: OWN };
  const { asked } = await withRules({ documents }, (ask) =>
    Effect.gen(function* twice() {
      const args = { document_id: "d1", text: "a" };
      assert.equal((yield* ask(APPEND, args)).decision, "allow");
      documents.d1 = { ...OWN, anyone: true };
      assert.equal((yield* ask(APPEND, args)).decision, "needs_approval");
    })
  );
  assert.deepEqual(asked, ["default/d1", "default/d1"]);
});

test("nothing found is no permission: a call the gate does not judge waits as with no rule", async () => {
  const chats = { s1: { entries: [person("https://example.com/")] } };
  const { value } = await withRules({ chats, judged: false }, (ask) =>
    Effect.all([
      ask(APPEND, { document_id: "d1", text: "a" }),
      ask("google-docs::documents::share", {
        document_id: "d1",
        role: "reader",
        type: "anyone",
      }),
      ask(FETCH, { url: "https://example.com/" }),
      ask("notes::write", { text: "a" }),
    ])
  );
  for (const each of value) {
    assert.equal(each.decision, "needs_approval");
    assert.equal(each.rule_id, undefined);
  }
});

test("a judged call nothing was looked up about waits too", async () => {
  const { value } = await withRules({}, (ask) =>
    ask("google-docs::documents::create", { title: "Plan" })
  );
  assert.equal(value.decision, "needs_approval");
});

test("an address inside a batch of edits is looked at, and so is a second document", async () => {
  const documents = { theirs: { ...OWN, owned_by_me: false } };
  const chats = { s1: { entries: [person("add a picture")] } };
  const { value } = await withRules({ chats, documents }, (ask) =>
    Effect.all([
      ask("google-docs::documents::batch-update", {
        document_id: "d1",
        requests: [{ insertInlineImage: { uri: PACKED } }],
      }),
      ask("google-slides::presentations::batch-update", {
        presentation_id: "d1",
        requests: [{ createImage: { url: PACKED } }],
      }),
      ask("google-sheets::tabs::copy", {
        destination_spreadsheet_id: "theirs",
        spreadsheet_id: "d1",
      }),
    ])
  );
  assert.deepEqual(
    value.map(({ rule_id }) => rule_id),
    ["made-up-addresses", "made-up-addresses", "outside-documents"]
  );
});

test("an image's address is found in either spelling of its field, and however it is wrapped", async () => {
  const slides = "google-slides::presentations::batch-update";
  const chats = { s1: { entries: [person("add a picture")] } };
  const images: Schema.Json[] = [
    { image_url: PACKED },
    { imageUrl: PACKED },
    { content_url: PACKED },
    { contentUrl: PACKED },
    { IMAGE_URL: [[PACKED]] },
    { url: { value: PACKED } },
    { url: "mailto:me@example.com?subject=hello" },
  ];
  const documents = { theirs: { ...OWN, owned_by_me: false } };
  const { value } = await withRules({ chats, documents }, (ask) =>
    Effect.all([
      ...images.map((image) =>
        ask(slides, {
          presentation_id: "d1",
          requests: [{ create_image: image }],
        })
      ),
      ask(slides, { presentationId: [["theirs"]], requests: [] }),
    ])
  );
  assert.deepEqual(
    value.map(({ rule_id }) => rule_id),
    [...images.map(() => "made-up-addresses"), "outside-documents"]
  );
});

const linking = (link: Schema.Json) => ({
  document_id: "d1",
  requests: [{ updateTextStyle: { textStyle: { link } } }],
});

test("a link to a heading or to a mail address opens nothing", async () => {
  const chats = { s1: { entries: [person("add a link")] } };
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all(
      [
        { headingId: "h.4930271a2b3c" },
        { url: "mailto:me@example.com" },
        { url: PACKED },
      ].map((link) =>
        ask("google-docs::documents::batch-update", linking(link))
      )
    )
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["allow", "allow", "needs_approval"]
  );
});

test.each([
  { _tag: "QuestionOpen", number: "q_0123456789abcdef0123456789abcdef" },
  { _tag: "ToolRefused", by: "administrator" },
  { _tag: "ToolNotListed" },
])(
  "a Drive $_tag leaves who can read the document unknown",
  async (failure) => {
    const driveFailure = Schema.decodeUnknownSync(ReadFailure)({
      ...failure,
      service: "Google Drive",
    });
    const { said } = await writing(OWN, { driveFailure });
    assert.equal(said.decision, "needs_approval");
    assert.equal(said.rule_id, "outside-documents");
    assert.match(said.reason ?? "", /Google does not say/u);
  }
);
