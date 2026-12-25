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
  addressList,
  approvalLine,
  asAddresses,
  asked,
  askedWithTotals,
  bareAddress,
  elseTotals,
  exact,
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
  ["ada@g\u1ECDogle.example", "with \u1ECD"],
  [
    "ada@\u00E4\u00EB\u00EF\u00F6\u00FC.example",
    "with \u00E4 \u00EB \u00EF and 2 more",
  ],
  ["ada@ex\u0430mpl\u00E9.com", "CYRILLIC \u0430, with \u00E9"],
  ["ada@\u0131stanbul.example", "U+0131"],
  ["https://ex\u0430mple.com/in", "CYRILLIC \u0430"],
  ["https://example.com\u2044in.example.org/", "U+2044"],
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
    assert.match(addressed(nowhere), / \(NO HOST ANYBODY CAN READ\)$/u);
  }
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
    String.raw`"ada@example.com\" (with ü" (NO HOST ANYBODY CAN READ, with ü)`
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
  assert.equal(
    addressedInFew("https://xn--exmple-cua.com"),
    '"https://xn--exmple-cua.com" (READS AS "ex\u00E4mple.com")'
  );
  assert.equal(
    addressedInFew("ada@ex\u0430mple.com"),
    addressed("ada@ex\u0430mple.com")
  );
});

test("a word for all of them says how many are odd", () => {
  const links = ["https://example.com/a", "https://ex\u0430mple.com/b"];
  assert.equal(files(links), "files (1 WITH ODD LETTERS)");
  assert.equal(
    files(["https://ex\u00E4mple.com"]),
    "files (1 with letters like \u00FC)"
  );
  assert.equal(files(links.slice(0, 1)), "files");
  assert.deepEqual(links.map(isOddAddress), [false, true]);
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
