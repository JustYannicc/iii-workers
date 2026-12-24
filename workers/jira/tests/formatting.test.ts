// What of a text's formatting goes when another takes its place, plain or a document: what goes
// along, and what says something the new text does not.
import assert from "node:assert/strict";

import { fromAdf } from "atlassian";
import { Schema } from "effect";
import { test } from "vitest";

import { lossOf } from "../src/formatting.ts";
import { textToAdf } from "../src/rich-text.ts";

type Content = readonly Schema.JsonObject[];

const text = (value: string, ...marks: Content) => ({
  marks,
  text: value,
  type: "text",
});
const paragraph = (...content: Content) => ({ content, type: "paragraph" });
const doc = (...content: Content) => ({ content, type: "doc", version: 1 });
const item = (...content: Content) => ({ content, type: "listItem" });
const bullets = (...lines: readonly string[]) => ({
  content: lines.map((line) => item(paragraph(text(line)))),
  type: "bulletList",
});
const numbered = (...lines: readonly string[]) => ({
  ...bullets(...lines),
  type: "orderedList",
});
const mention = (id: string, name?: string) => ({
  attrs: name === undefined ? { id } : { id, text: name },
  type: "mention",
});
const heading = (value: string) => ({
  attrs: { level: 2 },
  content: [text(value)],
  type: "heading",
});

const asJson = Schema.decodeUnknownSync(Schema.Json);
/** What is lost when `written` replaces the document: all of it, and what needs the person's word. */
const loses = (
  document: Schema.JsonObject | ReturnType<typeof textToAdf>,
  written: string | Schema.JsonObject
) => {
  const { all, means } = lossOf(asJson(document), written);
  return { all: [...all].toSorted(), asks: [...means].toSorted() };
};
const NOTHING = { all: [], asks: [] };
const passes = (...all: readonly string[]) => ({ all, asks: [] });
const asks = (...all: readonly string[]) => ({ all, asks: all });

test("plain text loses nothing", () => {
  assert.deepEqual(loses(textToAdf("One\ntwo\n\nThree"), "x"), NOTHING);
  // Jira numbers its paragraphs; that says nothing.
  const known = { ...paragraph(text("x")), attrs: { localId: "a1" } };
  assert.deepEqual(loses(doc(known), "y"), NOTHING);
  assert.deepEqual(
    loses(doc({ attrs: { text: "🙂" }, type: "emoji" }), "x"),
    NOTHING
  );
});

test("the look goes along", () => {
  const styled = ["strong", "em", "underline", "textColor"].map((type) =>
    paragraph(text("Goal", { type }))
  );
  assert.deepEqual(loses(doc(...styled), "Aim"), passes("text styles"));
  assert.deepEqual(loses(doc({ type: "rule" }), "Aim"), passes("dividers"));
  assert.deepEqual(
    loses(doc(paragraph(text("a()", { type: "code" }))), "b()"),
    passes("inline code")
  );
});

test("what the text says again goes along, and else has to be said", () => {
  const url = "https://example.com/a";
  const link = (href: string) =>
    doc(paragraph(text("the page", { attrs: { href }, type: "link" })));
  const card = doc(paragraph({ attrs: { url }, type: "inlineCard" }));
  const day = doc(
    paragraph({ attrs: { timestamp: "1765152000000" }, type: "date" })
  );
  const ada = doc(
    paragraph({ attrs: { id: "u-1", text: "@Ada" }, type: "mention" })
  );
  const cases = [
    [link(url), `See ${url}.`, "links"],
    [link(`${url}/`), "See example.com/a, please", "links"],
    [link("mailto:ada@example.com"), "Write to ada@example.com", "links"],
    [card, `(${url})`, "links"],
    [day, "Due 2025-12-08", "dates"],
    [ada, "Ask @Ada, please", "mentions"],
  ] as const;
  for (const [document, written, kind] of cases) {
    assert.deepEqual(loses(document, written), passes(kind), written);
  }
  // Another address, day or name that only begins or ends the same is another one.
  const others = [
    [link(url), "the page", "links"],
    [link(url), `${url}b`, "links"],
    [link(url), `${url}/b`, "links"],
    [link(url), "https://not.example.com/a", "links"],
    [card, `${url}?b=1`, "links"],
    [day, "Due 2025-12-09", "dates"],
    [ada, "Ask @Adam", "mentions"],
    [ada, "Ask [~accountid:u-2]", "mentions"],
  ] as const;
  for (const [document, written, kind] of others) {
    assert.deepEqual(loses(document, written), asks(kind), written);
  }
  // Written as a mention, it stays one.
  assert.deepEqual(loses(ada, "Ask [~accountid:u-1]"), NOTHING);
  // An id the writer does not take for a mention is written as text.
  const odd = { attrs: { id: "a.b" }, type: "mention" };
  assert.deepEqual(
    loses(doc(paragraph(odd)), "Ask [~accountid:a.b]"),
    asks("mentions")
  );
  // A card without an address, and one that lists what a search finds.
  const bare = { attrs: { data: {} }, type: "inlineCard" };
  assert.deepEqual(loses(doc(paragraph(bare)), url), asks("links"));
});

test("a list or headings go along when the text keeps most of their lines", () => {
  const document = doc(
    heading("Steps"),
    bullets("Take the tiles off", "Dry the beams", "Put new tiles on")
  );
  const kept = passes("headings", "lists");
  // Written back as it was read.
  assert.deepEqual(loses(document, fromAdf(document) ?? ""), kept);
  // One line changed, one dropped, other bullets.
  assert.deepEqual(
    loses(
      document,
      "## Steps\n1. Take the tiles off\n2. Dry all beams\n3. Put new tiles on"
    ),
    kept
  );
  assert.deepEqual(
    loses(document, "Steps\n* Take the tiles off\n* Put new tiles on"),
    kept
  );
  assert.deepEqual(
    loses(document, "New tiles, please"),
    asks("headings", "lists")
  );
  // The lines run into one paragraph are no lines any more.
  assert.deepEqual(
    loses(document, "Steps\nTake the tiles off Dry the beams Put new tiles on"),
    { all: ["headings", "lists"], asks: ["lists"] }
  );
  // Each list counts by itself: keeping the long one does not excuse the other.
  assert.deepEqual(
    loses(
      doc(bullets("a", "b", "c", "d"), paragraph(text("x")), bullets("e", "f")),
      "- a\n- b\n- c\n- d\n\nx"
    ),
    asks("lists")
  );
  // A person named in an item is written as a mention and read as a name.
  const named = {
    content: [item(paragraph(text("Ask "), mention("u-1", "@Ada")))],
    type: "bulletList",
  };
  assert.deepEqual(
    loses(doc(named), "- Ask [~accountid:u-1]"),
    passes("lists")
  );
});

test("an everyday edit of a list or a heading goes along", () => {
  const two = bullets("one", "two");
  const list = passes("lists");
  const cases = [
    [bullets("Teh deposit is due"), "- The deposit is due"],
    [bullets("One", "Two", "Three"), "- One.\n- Two.\n- Three"],
    [
      bullets("Update the docs"),
      "- Update the docs, and tell the team by Friday",
    ],
    // Four items, two of them dropped: who wrote that could read them all.
    [
      bullets("Pay the deposit", "Book the hall", "Cancel it", "Tell the cook"),
      "- Pay the deposit\n- Book the hall",
    ],
    ...[
      "One\nTwo",
      "+ one\n+ two",
      "– one\n– two",
      "a) one\nb) two",
      "- [ ] one\n- [ ] two",
      "- **one**\n- **two**",
    ].map((written) => [two, written] as const),
  ] as const;
  for (const [document, written] of cases) {
    assert.deepEqual(loses(doc(document), written), list, written);
  }
  assert.deepEqual(
    loses(doc(heading("Backgroud"), paragraph(text("x"))), "Background\n\nx"),
    passes("headings")
  );
  // Written back as read, whatever the item's own text begins with.
  for (const own of ["3. party access", "2) x", "- x", "@someone knows"]) {
    const document = doc(bullets(own));
    assert.deepEqual(loses(document, fromAdf(document) ?? ""), list, own);
  }
});

test("a line is kept with most of its words, and a word with most of its letters", () => {
  const cases = [
    // Two of three words, and half of two.
    ["Take tiles off", "Take tiles down", true],
    ["Buy milk", "Buy bread", false],
    // A slip in the middle, at the end and at the start; half of the letters is another word.
    ["Backgroud", "Background", true],
    ["Backgroun", "Background", true],
    ["Vackground", "Background", true],
    ["Door", "Dogs", false],
    ["TILES", "Tiles", true],
    ["Teh", "The", true],
  ] as const;
  for (const [old, written, isKept] of cases) {
    assert.deepEqual(
      loses(doc(heading(old)), written),
      isKept ? passes("headings") : asks("headings"),
      `${old} > ${written}`
    );
  }
  // Exactly half of the lines is enough.
  assert.deepEqual(
    loses(doc(bullets("Dry the beams", "Paint it")), "Dry the beams"),
    passes("lists")
  );
});

test("a list or a heading of which less than half is left asks", () => {
  const cases = [
    [bullets("Pay Ada", "Book the hall", "Call Bob"), "- Book the hall"],
    [bullets("Pay the deposit"), "Everything is settled"],
    // Said once, a repeated line is there once.
    [bullets("yes", "yes", "yes", "Pay 300", "Call Bob"), "yes"],
  ] as const;
  for (const [document, written] of cases) {
    assert.deepEqual(loses(doc(document), written), asks("lists"), written);
  }
  assert.deepEqual(
    loses(doc(heading("Goal"), paragraph(text("x"))), "Risks\n\nx"),
    asks("headings")
  );
});

test("what reading does not show of a list asks: its numbers, and what belongs to what", () => {
  const steps = doc(
    numbered("Stop the server", "Take a backup", "Migrate"),
    paragraph(text("If step 3 fails, go back to step 2."))
  );
  assert.deepEqual(loses(steps, fromAdf(steps) ?? ""), asks("numbered lists"));
  assert.deepEqual(
    loses(steps, "1. Stop the server\n2. Take a backup\n3) Migrate it"),
    passes("numbered lists")
  );
  // However the number is written; one inside a line's words is none.
  const two = doc(numbered("Stop", "Start"));
  for (const written of [
    "- 1. Stop\n- 2. Start",
    "1.Stop\n2.Start",
    "**1.** Stop\n**2.** Start",
    "(1) Stop\n(2) Start",
  ]) {
    assert.deepEqual(loses(two, written), passes("numbered lists"), written);
  }
  assert.deepEqual(
    loses(doc(numbered("5 litres stop", "Start")), "1.5 litres stop\nStart"),
    asks("numbered lists")
  );
  // Only an item's first line has a number.
  const long = doc({
    content: ["One", "Two"].map((line) =>
      item(
        paragraph(text(`${line} goes first`)),
        paragraph(text(`${line} has more`)),
        paragraph(text(`${line} ends here`))
      )
    ),
    type: "orderedList",
  });
  assert.deepEqual(
    loses(
      long,
      "1. One goes first\nOne has more\nOne ends here\n2. Two goes first\nTwo has more\nTwo ends here"
    ),
    passes("numbered lists")
  );
  // One that goes on from another list at 5 shows no 5 when it is read.
  const later = { ...numbered("Stop", "Start"), attrs: { order: 5 } };
  assert.deepEqual(
    loses(doc(later), "1. Stop\n2. Start"),
    asks("numbered lists")
  );
  const inside = doc({
    content: [
      item(paragraph(text("Allowed")), bullets("read", "list")),
      item(paragraph(text("Forbidden")), bullets("delete", "write")),
    ],
    type: "bulletList",
  });
  assert.deepEqual(loses(inside, fromAdf(inside) ?? ""), {
    all: ["lists", "nested lists"],
    asks: ["nested lists"],
  });
});

test("a mention that becomes plain text is told, each one of them", () => {
  const ada = mention("u-1", "@Ada");
  const twice = doc(paragraph(ada, text(" builds, "), ada, text(" tests")));
  const both = "[~accountid:u-1] builds, [~accountid:u-1] tests";
  assert.deepEqual(loses(twice, both), NOTHING);
  // One is a name now, or gone: Ada is told all the same, so the call need not say it.
  for (const written of [
    "[~accountid:u-1] builds, @Ada tests",
    "[~accountid:u-1] builds and tests",
    "@Ada builds, @Ada tests",
  ]) {
    assert.deepEqual(loses(twice, written), passes("mentions"), written);
  }
  assert.deepEqual(loses(twice, "She builds"), asks("mentions"));
  // One Jira gives no name reads as @someone, and is written back as that.
  const nameless = doc(paragraph(mention("u-2")));
  assert.deepEqual(
    loses(nameless, fromAdf(nameless) ?? ""),
    passes("mentions")
  );
});

test("what words can't say always asks", () => {
  const cases = [
    [{ type: "table" }, "tables"],
    [{ content: [paragraph(text("x"))], type: "panel" }, "panels"],
    [{ content: [text("x")], type: "codeBlock" }, "code blocks"],
    [{ content: [paragraph(text("x"))], type: "blockquote" }, "quotes"],
    [{ attrs: { text: "x" }, type: "status" }, "status labels"],
    [{ attrs: { text: ":party-parrot:" }, type: "emoji" }, "emoji"],
    [{ attrs: { shortName: ":party-parrot:" }, type: "emoji" }, "emoji"],
    [paragraph(text("x", { type: "strike" })), "struck-out text"],
    [paragraph(text("x", { type: "subsup" })), "raised or lowered text"],
  ] as const;
  for (const [node, kind] of cases) {
    assert.deepEqual(loses(doc(node), "x"), asks(kind), kind);
    // A document that has it still loses nothing.
    assert.deepEqual(
      loses(doc(node), doc(node, paragraph(text("y")))),
      NOTHING
    );
  }
});

const table = (...cells: readonly string[]) => ({
  content: cells.map((cell) => ({
    content: [{ content: [paragraph(text(cell))], type: "tableCell" }],
    type: "tableRow",
  })),
  type: "table",
});
const linked = (href: string, words = "the page") =>
  paragraph(text(words, { attrs: { href }, type: "link" }));

test("a document loses what it leaves out, by the same rule as plain words", () => {
  const url = "https://example.com/a";
  const there = doc(paragraph(text("Prices")), table("Tiles"), linked(url));
  // The words around it, or in it, are changed: it is still there.
  assert.deepEqual(
    loses(there, doc(paragraph(text("New")), table("Tiles", "x"), linked(url))),
    NOTHING
  );
  assert.deepEqual(loses(there, doc(linked(url))), asks("tables"));
  assert.deepEqual(
    loses(there, doc(table("Tiles"), paragraph(text("the page")))),
    asks("links")
  );
  // The address written out says it, one that leads elsewhere does not, and a card is a link too.
  assert.deepEqual(
    loses(there, doc(table("Tiles"), paragraph(text(`See ${url}`)))),
    passes("links")
  );
  assert.deepEqual(
    loses(there, doc(table("Tiles"), linked(`${url}/b`))),
    asks("links")
  );
  assert.deepEqual(
    loses(
      there,
      doc(
        table("Tiles"),
        paragraph({ attrs: { url }, type: "inlineCard" }),
        paragraph(text("x"))
      )
    ),
    NOTHING
  );
  // Once is enough for whoever looks for it.
  assert.deepEqual(
    loses(doc(linked(url), linked(url)), doc(linked(url))),
    passes("links")
  );
});

test("of several of a kind, the one that is left is not taken for the one that went", () => {
  const two = doc(table("Tiles"), table("Beams"));
  assert.deepEqual(loses(two, doc(table("Beams"))), asks("tables"));
  assert.deepEqual(loses(two, doc(table("Beams"), table("Paint"))), NOTHING);
  const lists = doc(bullets("Pay Ada", "Pay Bob"), bullets("Dry", "Paint"));
  assert.deepEqual(loses(lists, doc(bullets("Dry", "Paint"))), asks("lists"));
});

test("a document that turns a list into lines, or bold into plain words, says so", () => {
  const there = doc(
    heading("Steps"),
    bullets("Take the tiles off", "Dry the beams"),
    paragraph(text("Soon", { type: "strong" }))
  );
  assert.deepEqual(
    loses(
      there,
      doc(
        paragraph(text("Steps")),
        paragraph(text("Take the tiles off")),
        paragraph(text("Dry the beams")),
        paragraph(text("Soon"))
      )
    ),
    passes("headings", "lists", "text styles")
  );
  const ada = mention("u-1", "@Ada");
  const asked = doc(paragraph(text("Ask "), ada));
  assert.deepEqual(loses(asked, doc(paragraph(ada, text("?")))), NOTHING);
  assert.deepEqual(loses(asked, doc(paragraph(text("x")))), asks("mentions"));
});

const line = (...parts: Content) => doc(paragraph(...parts));

test("words struck out or raised are these words: moved to others it is lost, a slip mended is none", () => {
  const strike = { type: "strike" };
  const up = { attrs: { type: "sup" }, type: "subsup" };
  const down = { attrs: { type: "sub" }, type: "subsup" };
  const old = line(text("Pay "), text("300", strike), text(" 400 euros"));
  const struck = "struck-out text";
  const cases = [
    // Moved to other words, however alike they are, or lifted.
    [
      old,
      line(text("Pay 300 "), text("400", strike), text(" euros")),
      asks(struck),
    ],
    [
      line(text("Do "), text("not", strike), text(" delete now")),
      line(text("Do not delete "), text("now", strike)),
      asks(struck),
    ],
    [old, line(text("Pay 400 euros")), asks(struck)],
    [
      line(text("teh old price", strike)),
      line(text("something else", strike)),
      asks(struck),
    ],
    // Changed around it, mended inside it, or sent in two pieces.
    [old, line(text("Pay "), text("300", strike), text(" 450 euros")), NOTHING],
    [
      line(text("teh old price", strike)),
      line(text("the old price", strike)),
      NOTHING,
    ],
    [
      line(text("old price", strike)),
      line(text("old ", strike), text("price", strike, { type: "strong" })),
      NOTHING,
    ],
    [
      line(text("see "), text("teh note", up)),
      line(text("see "), text("the note", up)),
      NOTHING,
    ],
    // Raised is not lowered, and what is mentioned under it counts as its words.
    [
      line(text("m"), text("2", up)),
      line(text("m"), text("2", down)),
      asks("raised or lowered text"),
    ],
    [
      line(
        { ...mention("u-1", "@Ada"), marks: [strike] },
        mention("u-2", "@Bob")
      ),
      line(mention("u-1", "@Ada"), {
        ...mention("u-2", "@Bob"),
        marks: [strike],
      }),
      asks(struck),
    ],
  ] as const;
  for (const [before, after, expected] of cases) {
    assert.deepEqual(loses(before, after), expected, JSON.stringify(after));
  }
});
