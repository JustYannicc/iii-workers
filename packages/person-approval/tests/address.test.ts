// An address in a line says what is odd about it, in words behind it; a plain one reads as any name.
import assert from "node:assert/strict";
import { domainToASCII, domainToUnicode } from "node:url";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { inLetters } from "../src/host-letters.ts";
import {
  address,
  addressed,
  addressedInFew,
  addressedOnce,
  addressList,
  approvalLine,
  asAddresses,
  atLength,
  asked,
  askedWithTotals,
  bareAddress,
  cutAddress,
  cutSized,
  elseTotals,
  exact,
  firstShown,
  inRoom,
  isOddAddress,
  line,
  named,
  oddCount,
  shown,
} from "../src/line.ts";
import type { Said } from "../src/line.ts";
import { unmarkedAddresses } from "../src/testing.ts";

test.each([
  "ada@example.com",
  "Ada+list@Example.com",
  "0a1b+list@example.com",
  "ada@localhost",
  "example.com",
  "example.com:8443",
  "https://example.com",
  "https://Example.com:8443/in?to=a#b",
  "http://[::1]:3000/",
  "webcal://example.com/plan.ics",
  // Its path is no matter, however long it is.
  `https://example.com/${"a".repeat(220)}`,
  // A path does not decide where one arrives.
  "https://example.com/\u0434\u0430",
])("a plain address reads as any name: %s", (plain) => {
  assert.equal(shown(address(plain)), shown(exact(plain)));
});

test.each([
  ["ada@ex\u0430mple.com", "CYRILLIC \u0430"],
  ["\u0430da@example.com", "CYRILLIC \u0430"],
  ["ada@\u0430\u0440\u0440\u04CF\u0435.com", "CYRILLIC LETTERS"],
  ["ada@\u03BFmega.com", "GREEK \u03BF"],
  // Letters written from right to left are not said by themselves.
  ["\u05D3\u05D5.com", "HEBREW LETTERS"],
  ["ada@b\u00FCcher.example", "with \u00FC"],
  // The same letter, written as two characters.
  ["ada@bu\u0308cher.example", "with \u00FC"],
  ["ada@fa\u00DF.example", "with \u00DF"],
  ["ada@g\u1ECDogle.example", "ODD LETTER \u1ECD"],
  // Known from names, and small only where it is part of one.
  ["pawe\u0142@example.com", "with \u0142"],
  ["ada@paypa\u0142.example", "ODD LETTER \u0142"],
  ["pawe\u0142@paypa\u0142.example", "ODD LETTER \u0142"],
  ["J\u00D8RN@example.com", "with \u00D8"],
  ["ada@\u1E37\u0173\u1ECD.example", "ODD LETTERS \u1E37 \u0173 \u1ECD"],
  ["ada@\u0161k\u00F3da.example", "with \u0161 \u00F3"],
  // It folds to s, and is none.
  ["me\u017F@example.com", "ODD LETTER \u017F"],
  // No font has a sign for either.
  ["bo\uE000@example.com", "ODD SIGN U+E000"],
  ["bo\u0378@example.com", "ODD SIGN U+0378"],
  [
    "ada@\u00E4\u00EB\u00EF\u00F6\u00FC.example",
    "with \u00E4 \u00EB \u00EF and 2 more",
  ],
  ["ada@ex\u0430mpl\u00E9.com", "CYRILLIC \u0430, with \u00E9"],
  ["ada@\u0131stanbul.example", "ODD SIGN U+0131"],
  ["https://ex\u0430mple.com/in", "CYRILLIC \u0430"],
  ["webcal://ex\u0430mple.com/plan.ics", "CYRILLIC \u0430"],
  ["https://example.com\u2044in.example.org/", "ODD SIGN U+2044"],
  ["b\u00FCcher.example", "with \u00FC"],
])("what is no plain letter stands behind the address: %s", (odd, words) => {
  assert.equal(shown(address(odd)), `${shown(exact(odd))} (${words})`);
});

test.each([
  ["https://xn--exmple-cua.com", '"ex\u00E4mple.com", with \u00E4'],
  ["https://XN--Exmple-CUA.com/in", '"ex\u00E4mple.com", with \u00E4'],
  // check-public: allow-next-line example.com with another letter, nobody's address
  ["ada@xn--exmple-4nf.com", '"ex\u0430mple.com", CYRILLIC \u0430'],
  ["xn--exmple-cua.com", '"ex\u00E4mple.com", with \u00E4'],
  ["https://ex%D0%B0mple.com/", '"ex\u0430mple.com", CYRILLIC \u0430'],
  ["ada@\uFF45xample.com", '"example.com"'],
  ["ada@exa\u200Bmple.com", '"example.com"'],
  // check-public: allow-next-line the loopback address as one number
  ["https://2130706433/", '"127.0.0.1"'],
])(
  "a host reads in its letters where the call writes it otherwise: %s",
  (written, reads) => {
    assert.equal(
      shown(address(written)),
      `${shown(exact(written))} (READS AS ${reads})`
    );
  }
);

test("where an address leads is said when something else stands before its host", () => {
  assert.equal(
    addressed("https://example.com@example.org/in"),
    '"https://example.com@example.org/in" (GOES TO "example.org")'
  );
  assert.match(
    addressed("webcal://example.com@example.org/plan.ics"),
    / \(GOES TO "example\.org"\)$/u
  );
  for (const unclear of [
    "https://example.com\\@example.org/in",
    "https:example.com",
    "https:\\\\example.com",
  ]) {
    assert.match(addressed(unclear), / \(CAN BE READ IN TWO WAYS\)$/u);
  }
  for (const nowhere of [
    "ada@",
    "ada@a b.com",
    "https:// example.com/",
    "Ada <ada@example.com>",
  ]) {
    assert.match(addressed(nowhere), / \(LEADS NOWHERE\)$/u);
  }
});

/** A stroke through a letter, or a mark beneath it: the second by where Unicode puts the sign. */
const EASILY_MISSED =
  /[øđłħðþ]|[\u0316-\u0319\u031C-\u0320\u0323-\u0333\u0339-\u033C\u0347-\u0349\u034D\u034E\u0353-\u0356]/iu;
const LATIN = Array.from({ length: 0x1f_00 - 0xc0 }, (_, at) =>
  String.fromCodePoint(0xc0 + at)
).filter((letter) => /\p{Script=Latin}/u.test(letter));

test("in a host no letter with a stroke through it or something beneath it is only noted", () => {
  const missed = LATIN.filter((letter) =>
    EASILY_MISSED.test(letter.normalize("NFD"))
  );
  assert.ok(missed.length > 150, `${missed.length}`);
  assert.deepEqual(
    missed.filter((letter) =>
      / \(with |, with |"$/u.test(addressed(`a${letter}b.example`))
    ),
    []
  );
  for (const letter of "\u00E7\u013A\u0142\u015F") {
    assert.equal(
      addressed(`ada@fa${letter}ebook.example`),
      `"ada@fa${letter}ebook.example" (ODD LETTER ${letter})`
    );
    assert.equal(
      addressed(`fran${letter}ois@example.com`),
      `"fran${letter}ois@example.com" (with ${letter})`
    );
  }
});

test("what nobody sees before the @ is said by its number", () => {
  assert.equal(
    addressed("gue\u200Bst@example.com"),
    String.raw`"gue\u200bst@example.com" (ODD SIGN U+200B)`
  );
});

test("the letters behind xn-- are those Node has for them", () => {
  const kinds = [0x4_30, 0xe0, 0x4e_00, 0x3_b1, 0x5_d0, 0x1_f6_00, 0x10_d0];
  let tried = 0;
  for (let at = 0; at < 4000; at += 1) {
    const name = Array.from({ length: 1 + (at % 7) }, (_, place) =>
      String.fromCodePoint(
        place % 3 === 0
          ? (kinds[(at + place) % kinds.length] ?? 0) +
              ((at * 31 + place * 13) % 20)
          : 97 + ((at * 7 + place) % 26)
      )
    ).join("");
    const host = domainToASCII(`${name}.example`);
    if (host !== "") {
      tried += 1;
      assert.equal(inLetters(host), domainToUnicode(host), host);
    }
  }
  assert.ok(tried > 3000, `${tried}`);
});

test("nothing in an address can pass for what stands behind it, and it is never cut", () => {
  assert.equal(
    addressed('ada@example.com" (with \u00FC'),
    String.raw`"ada@example.com\" (with ü" (LEADS NOWHERE, with ü)`
  );
  const long = `${"a".repeat(300)}@ex\u0430mple.com`;
  assert.equal(shown(address(long)), undefined);
  const most = `${"a".repeat(220)}@ex\u0430mple.com`;
  assert.equal(shown(address(most))?.includes(most), true);
});

test("without quotes only a plain one, and a list has each with its own", () => {
  assert.equal(shown(bareAddress("example.com")), "example.com");
  assert.equal(
    shown(bareAddress("ex\u00E4mple.com")),
    '"ex\u00E4mple.com" (with \u00E4)'
  );
  assert.equal(
    shown(addressList(["ada@example.com", "bo@ex\u00E4mple.com"])),
    '"ada@example.com", "bo@ex\u00E4mple.com" (with \u00E4)'
  );
});

const InviteInput = Schema.Struct({
  link: Schema.optionalKey(Schema.String),
  to: Schema.Array(Schema.String),
});
type Invite = typeof InviteInput.Type;
const people = (many: number, domain = "example.com") =>
  Array.from({ length: many }, (_, at) => `person-${at + 10}@${domain}`);
const inviting = (say: (words: string) => Said, isMarked: boolean) => {
  const invite = askedWithTotals(InviteInput, ({ link, to }) => {
    const all = named(to, "invited", "invited", (each) =>
      each.endsWith(".org")
    );
    return elseTotals(
      line`Invite ${isMarked ? addressList(to) : line`${exact(to.join(", "))}`}${link === undefined ? line`` : line` to ${say(link)}`}`,
      {
        always: line`Invite them${link === undefined ? line`` : line` to ${say(link)}`}`,
        parts: [isMarked ? asAddresses(all) : all],
      }
    );
  });
  return {
    contract: defineFunction({
      description: "Invites people.",
      error: Schema.Never,
      id: "rooms::invite",
      input: invite.input,
      onBehalf: "nobody_else",
      output: Schema.Struct({}),
    }),
    lineOf: async (input: Invite) => await Promise.resolve(invite.line(input)),
  };
};

test("among many, those with odd letters are named before all others", async () => {
  const { lineOf } = inviting(address, true);
  const text = await lineOf({
    to: [...people(30), "bo@example.org", "amy@ex\u0430mple.com"],
  });
  assert.match(
    text,
    /^32 invited\. Invite them\. More: open the whole call\. ODD: "amy@ex\u0430mple\.com" \(CYRILLIC \u0430\)\. Some of it: invited "bo@example\.org", "person-10@example\.com"/u
  );
  assert.ok(text.length <= 256, `${text.length}`);
  // It is not named twice, though it would be the first of the others.
  assert.equal(text.split("amy@").length, 2);
  assert.match(
    await lineOf({ to: [...people(30), "amy@b\u00FCcher.example"] }),
    /whole call\. Note: "amy@b\u00FCcher\.example" \(with \u00FC\)\. Some of it: invited "person-10/u
  );
  // Of plain ones nothing changes.
  assert.match(
    await lineOf({ to: people(30) }),
    /^30 invited\. Invite them\. More: open the whole call\. Some of it: invited "person-10/u
  );
  // One too long to stand whole keeps what is odd about it.
  assert.match(
    await lineOf({ to: [...people(30), `${"z".repeat(70)}@ex\u0430mple.com`] }),
    /ODD: "z+…" \(CYRILLIC \u0430\)/u
  );
  // Another alphabet before an umlaut, as many as fit, and how many more.
  assert.match(
    await lineOf({
      to: [
        ...people(30),
        "a@b\u00FCcher.example",
        ...people(9, "ex\u0430mple.com"),
      ],
    }),
    /ODD: "person-10@ex\u0430mple\.com" \(CYRILLIC \u0430\), .* and \d more$/u
  );
});

const files = (addresses: readonly string[]) =>
  shown(line`files${oddCount(addresses)}`);

const inviteTo = (most: number, to: string) =>
  shown(line`Invite ${address(to)} to ${exact("r".repeat(most))}`);

test("a small note goes where a line has no room otherwise, and nothing in capitals does", () => {
  const umlaut = "ada@ex\u00E4mple.com";
  assert.match(
    inviteTo(215, umlaut) ?? "",
    /ex\u00E4mple\.com" \(with \u00E4\) to/u
  );
  assert.match(inviteTo(224, umlaut) ?? "", /ex\u00E4mple\.com" to "r+"$/u);
  assert.equal(inviteTo(224, "ada@ex\u0430mple.com"), undefined);
  assert.equal(addressedInFew(umlaut), `"${umlaut}"`);
  // A letter few people know stays, in a host and before the @.
  assert.equal(inviteTo(224, "ada@paypa\u0142.example"), undefined);
  assert.equal(
    addressedInFew("ada@ex\u0430mple.com"),
    addressed("ada@ex\u0430mple.com")
  );
});

test("short of room a host in the form browsers send is said once, in its letters", () => {
  const written = "https://xn--exmple-cua.com:8443/in";
  assert.equal(
    addressedOnce(written),
    '"https://ex\u00E4mple.com:8443/in" (with \u00E4)'
  );
  assert.equal(addressedInFew(written), '"https://ex\u00E4mple.com:8443/in"');
  // check-public: allow-next-line example.com with another letter, nobody's address
  const cyrillic = "ada@xn--exmple-4nf.com";
  const once = '"ada@ex\u0430mple.com" (CYRILLIC \u0430)';
  assert.equal(addressedOnce(cyrillic), once);
  assert.equal(addressedInFew(cyrillic), once);
  // A line takes each only where it has no room for the one before.
  // check-public: allow-next-line example.com with an umlaut, nobody's address
  const umlaut = "ada@xn--exmple-cua.com";
  assert.match(
    inviteTo(180, umlaut) ?? "",
    /\(READS AS "ex\u00E4mple\.com", /u
  );
  assert.match(
    inviteTo(205, umlaut) ?? "",
    /^Invite "ada@ex\u00E4mple\.com" \(with \u00E4\) to/u
  );
  assert.match(
    inviteTo(224, umlaut) ?? "",
    /^Invite "ada@ex\u00E4mple\.com" to/u
  );
  assert.match(
    inviteTo(200, cyrillic) ?? "",
    /^Invite "ada@ex\u0430mple\.com" \(CYR/u
  );
  assert.equal(inviteTo(224, cyrillic), undefined);
  // Any other way to write a host is no form of its letters: both stay.
  for (const other of ["ada@\uFF45xample.com", "ada@exa\u200Bmple.com"]) {
    assert.match(addressedInFew(other), / \(READS AS "example\.com"\)$/u);
  }
});

/** What a link says in texts of that length, and in what words an address stands. */
const linkAt = (link: string, most: number, addresses?: "few" | "once") =>
  inRoom(cutAddress(link), {
    most,
    words: 2,
    ...(addresses !== undefined && { addresses }),
  });

test("a long link is cut after its host, never in it, and keeps what is odd about it", () => {
  const path = "path/".repeat(80);
  const cyrillic = `https://ex\u0430mple.com/${path}`;
  assert.equal(
    linkAt(cyrillic, 40),
    '"https://ex\u0430mple.com/path/path/path/pa\u2026" (CYRILLIC \u0430)'
  );
  // Whole up to the end of its host, however short a text is, also where a sign of it takes six as shown.
  assert.equal(
    linkAt(cyrillic, 10),
    // check-public: allow-next-line example.com with a sign in it, nobody's host
    '"https://ex\u0430mple.com/\u2026" (CYRILLIC \u0430)'
  );
  assert.equal(
    // check-public: allow-next-line example.com with a sign in it, nobody's host
    linkAt(`https://exa"m\u200Bple.com/${path}`, 10),
    // check-public: allow-next-line example.com with a sign in it, nobody's host
    String.raw`"https://exa\"m\u200bple.com/…" (READS AS "exa\"mple.com")`
  );
  assert.equal(
    linkAt(`https://example.com@example.org/${path}`, 10),
    // check-public: allow-next-line example.com, cut after its host
    '"https://example.com@example.org/\u2026" (GOES TO "example.org")'
  );
  assert.equal(
    linkAt(`https://example.com?to=${path}`, 10),
    '"https://example.com?\u2026"'
  );
  assert.equal(linkAt("https://example.com/a", 40), '"https://example.com/a"');
  assert.equal(
    linkAt(`${"a".repeat(60)}@example.com`, 10),
    `"${"a".repeat(60)}@example.com"`
  );
  // Short of room the same steps as any address.
  // check-public: allow-next-line example.com with an umlaut, nobody's host
  const umlaut = `https://xn--exmple-cua.com/${path}`;
  assert.match(
    linkAt(umlaut, 10),
    // check-public: allow-next-line example.com, cut after its host
    /^"https:\/\/xn--exmple-cua\.com\/\u2026" \(READS AS /u
  );
  assert.equal(
    linkAt(umlaut, 10, "once"),
    // check-public: allow-next-line example.com, cut after its host
    '"https://ex\u00E4mple.com/\u2026" (with \u00E4)'
  );
  // check-public: allow-next-line example.com, cut after its host
  assert.equal(linkAt(umlaut, 10, "few"), '"https://ex\u00E4mple.com/\u2026"');
  // In a line of its own it is what makes room for the rest.
  assert.match(
    shown(line`Attach ${cutAddress(cyrillic)} to ${exact("r".repeat(150))}`) ??
      "",
    /^Attach "https:\/\/ex\u0430mple\.com[^"]*\u2026" \(CYRILLIC \u0430\) to "r+"$/u
  );
});

/** A line as a worker puts it together itself: a subject that says how long it is when it is cut, and whom. */
const ownLine = (host: string, subject: string, more: number) =>
  firstShown([
    {
      lengths: [60, 20, 12, 8],
      says: (most) =>
        `Tell ${atLength(address(`ada@${host}`), most)} of ${atLength(cutSized(subject), most)}, ${"r".repeat(more)}`,
    },
  ]);

test("for a worker with lengths of its own an address takes less room only once every text is short", () => {
  // check-public: allow-next-line example.com with an umlaut, nobody's host
  const xn = "xn--exmple-cua.com";
  const subject = "The roof of the old house by the lake leaks again";
  assert.match(
    ownLine(xn, subject, 100),
    / \(READS AS "ex\u00E4mple\.com", with \u00E4\) of "The roof of the old house by the lake leaks again", /u
  );
  // The text is cut first, then a host in both forms is said once, then the note goes.
  assert.match(
    ownLine(xn, subject, 140),
    / \(READS AS "ex\u00E4mple\.com", with \u00E4\) of "The[^"]*\u2026" \(49 characters\), /u
  );
  const kinds = Array.from({ length: 256 }, (_, more) => {
    const text = ownLine(xn, subject, more);
    if (text.length > 256) {
      return "refused";
    }
    if (text.includes("READS AS")) {
      return "all";
    }
    return text.includes("(with \u00E4)") ? "once" : "few";
  });
  assert.deepEqual(
    kinds.filter((kind, at) => kind !== kinds[at - 1]),
    ["all", "once", "few", "refused"]
  );
});

test("no line is refused for a letter such as \u00FC, also where a text gets longer when it is cut", () => {
  for (const subject of ["word word", "x-subject", "The roof leaks again"]) {
    for (let more = 150; more < 256; more += 1) {
      const isShown = (host: string) =>
        ownLine(host, subject, more).length <= 256;
      assert.equal(isShown("ex\u00E4mple.com"), isShown("example.com"));
      // check-public: allow-next-line example.com with an umlaut, nobody's host
      assert.equal(isShown("xn--exmple-cua.com"), isShown("example.com"));
    }
  }
});

test("a line that fails while it is made leaves the next one all its words", () => {
  const umlaut = address("ada@ex\u00E4mple.com");
  assert.throws(
    () =>
      firstShown([
        {
          lengths: [8],
          says: (most) => {
            if (atLength(umlaut, most).endsWith('"')) {
              throw new Error("made wrong");
            }
            return "r".repeat(300);
          },
        },
      ]),
    /made wrong/u
  );
  assert.equal(atLength(umlaut, 8), '"ada@ex\u00E4mple.com" (with \u00E4)');
  // One inside another begins with all of them too, and hands back where the outer one was.
  const inner = () =>
    firstShown([{ lengths: [8], says: (most) => atLength(umlaut, most) }]);
  const seen: string[] = [];
  firstShown([
    {
      lengths: [8],
      says: (most) => {
        seen.push(inner(), atLength(umlaut, most));
        return "r".repeat(300);
      },
    },
  ]);
  assert.deepEqual(
    seen.map((text) => text.endsWith("(with \u00E4)")),
    [true, true, true, true, true, false]
  );
});

test("an address read once more says the same, also after thousands of others", () => {
  const odd = "ada@ex\u0430mple.com";
  const first = addressed(odd);
  for (let at = 0; at < 11_000; at += 1) {
    assert.equal(isOddAddress(`person${at}@example.com`), false);
  }
  assert.equal(addressed(odd), first);
  assert.match(first, / \(CYRILLIC \u0430\)$/u);
});

test("a word for all of them says how many are odd", () => {
  const links = ["https://example.com/a", "https://ex\u0430mple.com/b"];
  assert.equal(files(links), "files (1 WITH ODD LETTERS)");
  assert.equal(
    files(["https://ex\u00E4mple.com"]),
    "files (1 with letters like \u00FC)"
  );
  assert.equal(files(links.slice(0, 1)), "files");
  // In the shortest form too it claims no letter that is not there.
  assert.equal(
    shown(
      line`files${oddCount(["https://ex\u00E9mple.com"])} for ${exact("r".repeat(230))}`
    )?.slice(0, 16),
    "files (1 like \u00FC)"
  );
  // One with no room in any line is read all the same.
  const long = "a".repeat(400);
  assert.equal(
    files([`https://ex\u0430mple.com/${long}`, `${long}\u0430@example.com`]),
    "files (2 WITH ODD LETTERS)"
  );
  assert.equal(files([`https://example.com/${"a".repeat(9000)}`]), "files");
  assert.equal(
    files([`${"a".repeat(9000)}@example.com`]),
    "files (1 WITH ODD LETTERS)"
  );
  assert.match(
    addressed(`${"a".repeat(9000)}@example.com`),
    / \(TOO LONG TO READ\)$/u
  );
  assert.deepEqual(links.map(isOddAddress), [false, true]);
});

test("of several groups the one with another alphabet is named first, whichever group it is in", () => {
  const change = askedWithTotals(
    Schema.Struct({ off: InviteInput.fields.to, to: InviteInput.fields.to }),
    ({ off, to }) =>
      elseTotals(
        line`Take off ${addressList(off)}, invite ${addressList(to)}`,
        {
          always: line`Change who comes`,
          parts: [
            asAddresses(named(off, "TAKEN OFF", "TAKEN OFF")),
            asAddresses(named(to, "invited", "invited")),
          ],
        }
      )
  );
  assert.match(
    change.line({
      off: people(6, "b\u00FCcher.example"),
      to: [...people(20), "zoe@ex\u0430mple.com"],
    }),
    /^6 TAKEN OFF, 21 invited\. .*ODD: "zoe@ex\u0430mple\.com" \(CYRILLIC \u0430\), "person-10@b\u00FCcher\.example" \(with \u00FC\)/u
  );
});

const says = (always: number, odd: readonly string[]) => {
  const { line: read } = askedWithTotals(InviteInput, ({ to }) =>
    elseTotals(line`Invite ${addressList(to)}`, {
      always: line`Invite them to ${exact("r".repeat(always))}`,
      parts: [asAddresses(named(to, "invited", "invited"))],
    })
  );
  return read({ to: [...people(30), ...odd] });
};

test("a long one is named by its host where all of it has no room, unless what is odd is before that", () => {
  const long = `${"z".repeat(40)}@ex\u0430mple.com`;
  assert.match(
    says(150, [long]),
    /^31 invited\. .*ODD: at "ex\u0430mple\.com" \(CYRILLIC \u0430\)$/u
  );
  assert.match(
    says(150, [`${"z".repeat(40)}\u0430@example.com`]),
    /^31 invited \(1 WITH ODD LETTERS\)\. /u
  );
});

test("where none of them has room, the total says how many they are, and the call is not refused", () => {
  assert.match(
    says(175, ["zoe@ex\u0430mple.com"]),
    /^31 invited \(1 WITH ODD LETTERS\)\. Invite/u
  );
  assert.match(
    says(188, ["zoe@ex\u0430mple.com"]),
    /^31 invited \(1 ODD\)\. Invite/u
  );
  assert.match(
    says(175, ["zoe@ex\u00E4mple.com"]),
    /^31 invited \(1 with letters like \u00FC\)\. Invite/u
  );
});

const CALLS: readonly Invite[] = [
  { link: "https://example.com/room", to: ["ada@example.com"] },
  { to: people(30) },
];

test("unmarkedAddresses swaps a letter of each address and wants the line to say so", async () => {
  assert.deepEqual(
    await unmarkedAddresses({ calls: CALLS, ...inviting(address, true) }),
    []
  );
  const fix =
    "Fix: address(…) for it, addressList(…) for several, asAddresses(named(…)) in totals";
  assert.deepEqual(
    await unmarkedAddresses({ calls: CALLS, ...inviting(exact, false) }),
    ["link", "to[]"].map(
      (path) =>
        `rooms::invite: the line does not say that ${path} has another letter in it. ${fix}`
    )
  );
  // A link of any kind, and what is odd about another address does not stand for it.
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        {
          link: "webcal://example.com/plan.ics",
          to: ["b\u1ECD\u2044@example.com"],
        },
      ],
      ...inviting(exact, true),
    }),
    [
      `rooms::invite: the line does not say that link has another letter in it. ${fix}`,
    ]
  );
  // Only the link is said with exact, and what holds it is named.
  const onlyPeople = inviting(exact, true);
  assert.deepEqual(
    await unmarkedAddresses({
      calls: CALLS,
      held: { link: "it is the worker's own" },
      ...onlyPeople,
    }),
    []
  );
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [{ to: ["Ada"] }],
      held: { links: "none" },
      ...onlyPeople,
    }),
    [
      "rooms::invite: no call has an address in links",
      "rooms::invite: no call has an address",
    ]
  );
});

test("unmarkedAddresses takes a bare host by its field, and says when a call is refused then", async () => {
  const Share = Schema.Struct({ domain: Schema.String });
  const sharing = (isRefused: boolean) => {
    const share = asked(
      Share,
      ({ domain }) =>
        approvalLine(line`Share it with everyone at ${address(domain)}`, {
          account: undefined,
        }),
      ({ domain }) =>
        isRefused && domain !== "example.com" ? "another domain" : undefined
    );
    return {
      calls: [{ domain: "example.com" }],
      contract: defineFunction({
        description: "Shares it.",
        error: Schema.Never,
        id: "rooms::share",
        input: share.input,
        onBehalf: "nobody_else",
        output: Schema.Struct({}),
      }),
      hosts: ["domain"],
      lineOf: async (input: typeof Share.Type) =>
        await Promise.resolve(share.line(input)),
    };
  };
  assert.deepEqual(await unmarkedAddresses(sharing(false)), []);
  const [refused = ""] = await unmarkedAddresses(sharing(true));
  assert.match(
    refused,
    /^rooms::share: a call with another letter in domain is refused\./u
  );
});

const filled = (length: number) =>
  line`${exact("x".repeat(length))} ${address("bo@ex\u00E4mple.com")}`;

test("a line can be asked for only with all that is said of its addresses", () => {
  for (const addresses of ["all", "once", "few", undefined] as const) {
    assert.match(
      shown(filled(220), addresses && { addresses }) ?? "",
      / \(with \u00E4\)$/u
    );
  }
  const crowded = filled(230);
  assert.equal(shown(crowded, { addresses: "all" }), undefined);
  assert.equal(shown(crowded, { addresses: "once" }), undefined);
  assert.match(shown(crowded, { addresses: "few" }) ?? "", /mple\.com"$/u);
  assert.equal(shown(crowded), shown(crowded, { addresses: "few" }));
  // check-public: allow-next-line example.com with an umlaut, nobody's address
  const inBoth = line`${exact("x".repeat(205))} ${address("bo@xn--exmple-cua.com")}`;
  assert.equal(shown(inBoth, { addresses: "all" }), undefined);
  assert.match(
    shown(inBoth, { addresses: "once" }) ?? "",
    / "bo@ex\u00E4mple\.com" \(with \u00E4\)$/u
  );
});
