// A file or a picture leaves a draft for good only once the person approved exactly that, and only
// while it is still what they read. Every other change runs without asking.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import type { InlineCompose } from "../src/compose-contracts.ts";
import {
  AsksFirst,
  describeUpdateAnyDraft,
  NotHandedBack,
  NotWhatWasApproved,
  updateAnyDraft,
  updateDraft,
} from "../src/contracts.ts";
import { treeOf } from "../src/mime-tree.ts";
import { allowed, denied, linesOf, runs, untyped } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import {
  ALTERNATIVE,
  draftOf,
  gmailWith,
  goingOf,
  lines,
  MAIL,
  multi,
  PDF,
  PICTURE,
  PLAIN,
  Put,
  typesOf,
  WITH_PICTURE,
} from "./written-drafts.ts";

const PLANS = "Pl\u00E4ne.pdf (5 bytes)";
const INNER = "message/rfc822 (23 bytes)";
const SHOWN = "a.png (8 bytes)";
const NEW = { data: "aGk=", filename: "b.txt", mime_type: "text/plain" };
const SAME = { ...NEW, data: "JVBERi0=", mime_type: "application/pdf" };
const TWO = multi("mixed", "mix", ALTERNATIVE, PDF, MAIL);
const PICTURED = multi("mixed", "mix", WITH_PICTURE, PDF);
const inviting = (type: string) =>
  multi(
    "alternative",
    "alt",
    PLAIN,
    lines(`Content-Type: ${type}`, "", "BEGIN:VCALENDAR")
  );
const CALENDAR = "text/calendar (15 bytes)";
const INVITATION = {
  data: Buffer.from("BEGIN:VCALENDAR").toString("base64"),
  filename: "a.ics",
  mime_type: "text/calendar",
};
/** Several parts under one name, as some programs attach a folder or another mail's parts. */
const bundled = (...parts: readonly string[]) =>
  multi("mixed", "in", ...parts).replace(
    'boundary="in"',
    'boundary="in"\r\nContent-Disposition: attachment; filename="bundle"'
  );
const NOTE = lines("Content-Type: text/plain", "", "SECRET NOTE");
const BUNDLE = "bundle (holds text/plain (11 bytes), Pl\u00E4ne.pdf (5 bytes))";
const BUNDLED = multi("mixed", "mix", PLAIN, bundled(NOTE, PDF));

type Change = typeof InlineCompose.Type;

/** Each draft, a change of it, and what that takes out: its places, the files, and the pictures. */
const LOSING: readonly (readonly [
  string,
  Change,
  readonly number[],
  readonly string[],
  readonly string[],
])[] = [
  [TWO, { attachments: [] }, [1, 2], [PLANS, INNER], []],
  [TWO, { attachments: [NEW] }, [1, 2], [PLANS, INNER], []],
  // The one given again as it was stays, whatever it is called.
  [TWO, { attachments: [SAME] }, [2], [INNER], []],
  // The same bytes of another type open as something else.
  [
    TWO,
    { attachments: [{ ...SAME, mime_type: "text/plain" }] },
    [1, 2],
    [PLANS, INNER],
    [],
  ],
  // The picture is shown by the text that stays.
  [PICTURED, { attachments: [] }, [2], [PLANS], []],
  [PICTURED, { html: "<p>New</p>", attachments: [SAME] }, [1], [], [SHOWN]],
  [PICTURED, { attachments: [], html: "<p>New</p>" }, [1, 2], [PLANS], [SHOWN]],
  // One that no HTML shows is a file like any other.
  [
    multi("mixed", "mix", PLAIN, PICTURE),
    { attachments: [] },
    [1],
    [SHOWN],
    [],
  ],
  [PDF, { attachments: [] }, [1], [PLANS], []],
  [inviting("text/calendar"), { attachments: [] }, [1], [CALENDAR], []],
  // Nothing here writes the method that makes it an invitation.
  [
    inviting("text/calendar; method=REQUEST"),
    { attachments: [INVITATION] },
    [1],
    [CALENDAR],
    [],
  ],
  // A signature is a part of its own, and goes with a new text.
  [
    multi("signed", "sig", PLAIN, PDF),
    { attachments: [], body: "New" },
    [1],
    [PLANS],
    [],
  ],
  // What stands under one name goes with all that is in it, also when a part of it is given again.
  [BUNDLED, { attachments: [] }, [1], [BUNDLE], []],
  [BUNDLED, { attachments: [SAME], body: "New" }, [1], [BUNDLE], []],
];

test.each(LOSING)(
  "a change that takes a file or a picture out is left to the person's yes, and says what goes: %#",
  async (content, input, places, files_gone, pictures_gone) => {
    const gmail = gmailWith(draftOf(content));
    const { changes, failure } = await runs(
      updateDraft,
      { ...input, id: "r1" },
      gmail
    );
    assert.ok(failure instanceof AsksFirst, String(failure));
    assert.deepEqual(
      [failure.reason, failure.function_id, failure.goes],
      ["draft_files", updateAnyDraft.id, places]
    );
    assert.doesNotMatch(failure.message, /pdf|png|rfc822|calendar/u);
    assert.deepEqual(changes, []);

    const named = await goingOf(gmail, failure);
    assert.deepEqual(
      [named.files_gone, named.pictures_gone],
      [files_gone, pictures_gone]
    );
    const asked = { ...input, ...named, id: "r1" };
    const done = await allowed(updateAnyDraft, asked, gmail);
    assert.ok(done.result._tag === "Success", String(done.failure));
    assert.equal(done.changes.length, 1);
    for (const each of files_gone) {
      assert.ok(done.result.success.before.files.includes(each), each);
    }
    for (const without of [
      await denied(updateAnyDraft, asked, gmail),
      await runs(updateAnyDraft, asked, gmail),
    ]) {
      assert.ok(without.failure instanceof NeedsPersonApproval);
      assert.deepEqual(without.sent, []);
    }
  }
);

const encoded = (how: string, body: string) =>
  PDF.replace("base64", how).replace("JVBERi0=", body);
test("a change that takes nothing out for good runs without asking", async () => {
  for (const [content, input] of [
    [TWO, { subject: "New" }],
    [TWO, { to: ["cy@example.com"] }],
    [TWO, { body: "New: example.com/a" }],
    [TWO, { html: '<a href="https://example.com/a">New</a>' }],
    [PLAIN, { attachments: [] }],
    [PLAIN, { attachments: [NEW] }],
    [inviting("text/calendar"), { attachments: [INVITATION] }],
    [BUNDLED, { html: "<p>New</p>" }],
    [PICTURED, { html: '<p>New</p><img src="cid:pic1">' }],
    [PICTURED, { attachments: [SAME] }],
    [PICTURED, { attachments: [SAME], html: '<img src="cid:pic1">' }],
    // The picture is there as a file then.
    [
      PICTURED,
      {
        attachments: [
          SAME,
          { data: "iVBORw0KGgo=", filename: "b.png", mime_type: "image/png" },
        ],
        html: "<p>New</p>",
      },
    ],
    // The same bytes in every way a mail writes them.
    ...[
      PDF,
      encoded("7bit", "%PDF-"),
      encoded("quoted-printable", "=25PDF=\r\n-"),
    ]
      .map((file) => multi("mixed", "mix", PLAIN, file))
      .map((mixed) => [mixed, { attachments: [SAME] }] as const),
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { changes, failure } = await runs(
      updateDraft,
      { ...input, id: "r1" },
      gmailWith(draftOf(content))
    );
    assert.equal(failure, undefined, JSON.stringify(input));
    assert.equal(changes.length, 1);
  }
  // In a way nobody knows here, nobody can tell: it counts as going.
  const { failure } = await runs(
    updateDraft,
    { attachments: [SAME], id: "r1" },
    gmailWith(draftOf(multi("mixed", "mix", PLAIN, encoded("x-own", "%PDF-"))))
  );
  assert.ok(failure instanceof AsksFirst);
});

const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
/** Gmail's answer about the draft after somebody changed it: its message has another id. */
const renewed = (answer: ReturnType<Route>) =>
  readJson(JSON.stringify(answer).replaceAll('"m9"', '"m10"'));

const READ = {
  attachments: [],
  files_gone: [PLANS, INNER],
  id: "r1",
  message_id: "m9",
  pictures_gone: [],
  subject_now: "Re: Plans",
};

const largeFile = (size: number) =>
  gmailWith(
    draftOf(
      multi(
        "mixed",
        "mix",
        PLAIN,
        PDF.replace("JVBERi0=", Buffer.alloc(size).toString("base64"))
      )
    )
  );

test("removing a file still needs its exact size when the line rounds it", async () => {
  const gmail = largeFile(48_213);
  const input = { attachments: [], id: "r1" };
  const first = await runs(updateDraft, input, gmail);
  assert.ok(first.failure instanceof AsksFirst);
  const named = await goingOf(gmail, first.failure);
  assert.deepEqual(named.files_gone, ["Pl\u00E4ne.pdf (47 KB)"]);
  assert.deepEqual(named.file_bytes, [48_213]);
  const asked = { ...input, ...named };
  const same = await allowed(updateAnyDraft, asked, gmail);
  assert.equal(same.changes.length, 1);
  const changed = await allowed(updateAnyDraft, asked, largeFile(48_214));
  assert.ok(changed.failure instanceof NotWhatWasApproved);
  assert.deepEqual(changed.changes, []);
});

test("nothing changes when something else would go than the person read, or the draft is another by now", async () => {
  const gmail = gmailWith(draftOf(TWO));
  const kept = await allowed(
    updateAnyDraft,
    { ...READ, files_gone: READ.files_gone.toReversed() },
    gmail
  );
  assert.equal(kept.failure, undefined, "in any order");
  assert.deepEqual(
    typesOf(
      treeOf(
        Buffer.from(
          Schema.decodeUnknownSync(Put)(kept.changes[0]?.body).message.raw,
          "base64url"
        ).toString("latin1")
      )
    ),
    ["text/plain", "text/html"]
  );
  const others: readonly (readonly [
    Partial<typeof updateAnyDraft.input.Type>,
    Route,
  ])[] = [
    [{ files_gone: ["plan.pdf (5 bytes)", INNER] }, gmail],
    [{ files_gone: ["Pl\u00E4ne.pdf (6 bytes)", INNER] }, gmail],
    [{ files_gone: [PLANS] }, gmail],
    [{ files_gone: [PLANS, PLANS, INNER] }, gmail],
    [{ files_gone: [PLANS, PLANS] }, gmail],
    [{ pictures_gone: [SHOWN] }, gmail],
    [{ message_id: "m8" }, gmail],
    [{ subject_now: "Plans" }, gmail],
    // Another file under the same name and size: Gmail gives a changed draft another message.
    [
      {},
      (sent) =>
        renewed(gmailWith(draftOf(TWO.replace("JVBERi0=", "JVBERi1=")))(sent)),
    ],
    // A file was added, or one taken out, by the person in Gmail.
    [{}, gmailWith(draftOf(multi("mixed", "mix", PLAIN, PDF, MAIL, PICTURE)))],
    [{}, gmailWith(draftOf(multi("mixed", "mix", PLAIN, PDF)))],
    [{}, gmailWith(draftOf(PLAIN))],
  ];
  for (const [other, route] of others) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(
      updateAnyDraft,
      { ...READ, ...other },
      route
    );
    assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
    assert.doesNotMatch(failure.message, /pdf|Plans/u);
    assert.deepEqual(changes, []);
  }
});

test("where nobody can say what goes nothing does, not even with an approval", async () => {
  const everything = { attachments: [], body: "New", id: "r1" };
  const broken = multi("mixed", "mix", PLAIN, PDF).replace("--mix--", "");
  const written = gmailWith(draftOf(TWO));
  for (const route of [
    // A part that cannot be taken apart, and one that Gmail does not name.
    gmailWith(draftOf(broken)),
    (sent) =>
      sent.query?.format === "raw"
        ? written(sent)
        : gmailWith(draftOf(PLAIN))(sent),
    // Changed between the two looks at it.
    (sent) =>
      sent.query?.format === "raw" ? renewed(written(sent)) : written(sent),
  ] satisfies readonly Route[]) {
    for (const { changes, failure } of [
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      await runs(updateDraft, everything, route),
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      await allowed(updateAnyDraft, { ...READ, ...everything }, route),
    ]) {
      assert.ok(failure instanceof NotHandedBack, String(failure));
      assert.deepEqual(changes, []);
    }
  }
});

const TWICE = [SHOWN, SHOWN];
test("the draft is looked at last of all, with everything else there already", async () => {
  const body = "New: https://example.com/a";
  const asked = { body, forward_message_id: "m1", id: "r1" };
  const written = gmailWith(draftOf(TWO));
  const { failure, sent } = await runs(updateDraft, asked, written);
  assert.equal(failure, undefined);
  assert.deepEqual(
    sent.map(({ method, path, query }) =>
      [method, path.split("/").at(-1), query?.format].join(" ").trim()
    ),
    ["GET r1 full", "GET m1 full", "GET r1 raw", "GET r1 minimal", "PUT r1"]
  );
  // Somebody changed it since the look before that.
  for (const [contract, input] of [
    [updateDraft, { id: "r1", subject: "New" }],
    [updateAnyDraft, READ],
  ] as const) {
    const late: Route = (request) =>
      request.query?.format === "minimal"
        ? renewed(written(request))
        : written(request);
    const { changes, failure: refused } =
      contract === updateDraft
        ? // oxlint-disable-next-line no-await-in-loop -- one call after the other.
          await runs(updateDraft, input, late)
        : // oxlint-disable-next-line no-await-in-loop -- one call after the other.
          await allowed(updateAnyDraft, READ, late);
    assert.ok(refused instanceof NotHandedBack, String(refused));
    assert.deepEqual(changes, []);
  }
});

test("the line names the draft, all that goes, and what is there afterwards", async () => {
  const { attachments: _, ...others } = READ;
  const cases = [
    [READ, `"${PLANS}", "${INNER}". Files then: none`],
    // One stays, since it is given again: nothing here can call it new.
    [
      { ...READ, attachments: [SAME], files_gone: [INNER] },
      `"${INNER}". Files then: 1`,
    ],
    [
      { ...READ, body: "New", html: "<p>New</p>", pictures_gone: [SHOWN] },
      `"${PLANS}", "${INNER}" and 1 picture in its text ("${SHOWN}"). Files then: none. Also changed: text, HTML`,
    ],
    [
      { ...others, files_gone: [], html: "<p>New</p>", pictures_gone: TWICE },
      `2 pictures in its text ("${SHOWN}", "${SHOWN}"). Also changed: text as HTML`,
    ],
    [
      {
        ...READ,
        bcc: [],
        body: " ",
        cc: [""],
        subject: "",
        to: ["ada@example.com"],
      },
      `"${PLANS}", "${INNER}". Files then: none. Also changed: To. Emptied: text, subject, Cc, Bcc`,
    ],
    [
      { ...READ, body: "", forward_message_id: "m1" },
      `"${PLANS}", "${INNER}". Files then: none but the forwarded mail's. Also changed: text, a forwarded mail`,
    ],
    [
      { ...READ, attachments: [NEW, NEW], body: "x", forward_message_id: "m1" },
      `"${PLANS}", "${INNER}". Files then: 2 and the forwarded mail's. Also changed: text, a forwarded mail`,
    ],
    [
      {
        ...others,
        body: "x",
        files_gone: [],
        forward_message_id: "m1",
        pictures_gone: [SHOWN],
      },
      `1 picture in its text ("${SHOWN}"). Also changed: text, a forwarded mail with its files`,
    ],
    [
      { ...READ, reply_all: true, reply_to_message_id: "m1" },
      `"${PLANS}", "${INNER}". Files then: none. Also changed: made an answer to all`,
    ],
  ] as const;
  const said = await linesOf(
    describeUpdateAnyDraft,
    cases.map(([input]) => input)
  );
  assert.deepEqual(
    said,
    cases.map(
      ([, goes]) =>
        `Take out of the draft "Re: Plans" FOR GOOD: ${goes}. As default account`
    )
  );
  const [nameless = "", long = ""] = await linesOf(describeUpdateAnyDraft, [
    { ...READ, subject_now: null },
    { ...READ, subject_now: "Plans for the winter ".repeat(20) },
  ]);
  assert.match(nameless, /^Take out of the draft without a subject FOR/u);
  assert.match(
    long,
    /^Take out of the draft "Plans[^"]*…" \(420 characters\) FOR/u
  );
});

const FOUR = Array.from(
  { length: 4 },
  (_, at) => `${at}-${"photo ".repeat(6)}.png`
);
test("what no line can hold, or that takes nothing out, is refused, and the line says so", async () => {
  const gmail = gmailWith(draftOf(TWO));
  for (const other of [
    { files_gone: Array.from({ length: 20 }, (_, at) => `${at}-plan.pdf`) },
    { files_gone: [`${"plan ".repeat(60)}.pdf`] },
    // A picture may be a photo that is nowhere else: each is named, or none goes.
    { files_gone: [], pictures_gone: FOUR },
    { files_gone: [] },
  ]) {
    const input = { ...READ, ...other };
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const [line = ""] = await linesOf(describeUpdateAnyDraft, [input]);
    assert.match(
      line,
      /refused: .*(?:take the files and pictures out in several calls|nothing that goes)/u
    );
    assert.ok(line.length <= 256);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(updateAnyDraft, input, gmail);
    assert.equal(failure?._tag, "CallFailed", line);
    assert.deepEqual(sent, []);
  }
});

test("a stray field is refused and the one the engine adds is accepted", async () => {
  const gmail = gmailWith(draftOf(TWO));
  const any = untyped(updateAnyDraft);
  const engines = await allowed(
    any,
    { ...READ, _caller_worker_id: "w1" },
    gmail
  );
  assert.equal(engines.failure, undefined);
  const alone = await runs(
    untyped(updateDraft),
    { _caller_worker_id: "w1", id: "r1", subject: "New" },
    gmail
  );
  assert.equal(alone.failure, undefined);
  const plain = untyped(updateDraft);
  for (const [{ changes, failure }, why] of [
    [await runs(any, { ...READ, attachment: [] }, gmail), /takes no field …/u],
    [
      await runs(plain, { attachment: [], id: "r1", subject: "New" }, gmail),
      /attachment/u,
    ],
  ] as const) {
    assert.match(String(failure), why);
    assert.deepEqual(changes, []);
  }
});
