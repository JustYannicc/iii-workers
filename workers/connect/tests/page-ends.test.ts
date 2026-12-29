// What the page says of an account that ends.
import assert from "node:assert/strict";

import { test } from "vitest";

import { askingOf } from "../ui/src/ends-accounts.ts";
import { endsLine, endsLines, worksUntil } from "../ui/src/ends-words.ts";
import type { EndsAccount } from "../ui/src/ends-words.ts";

const now = new Date("2027-03-10T12:00:00.000Z");
const ends = { at: "2027-03-23T12:00:00.000Z", latest: false, soon: true };

test("a row says the day, and that it is the latest when it may be sooner", () => {
  assert.equal(endsLine(ends, "Spotify", now), "Ends on 23 March.");
  assert.equal(
    endsLine({ ...ends, latest: true }, "npm", now),
    "Ends by 23 March."
  );
  assert.equal(
    endsLine({ ...ends, open_app: true }, "WhatsApp", now),
    "Open WhatsApp on your phone before 23 March, or it unlinks this server."
  );
});

test("an end within the day comes with its time", () => {
  assert.match(
    endsLine({ ...ends, at: "2027-03-10T20:30:00.000Z" }, "Gym", now),
    /^Ends on 1[01] March at \d{2}:\d{2}\.$/u
  );
});

test("an end far off is said only in the menu", () => {
  assert.equal(worksUntil(ends, now), undefined);
  assert.equal(worksUntil(undefined, now), undefined);
  assert.equal(
    worksUntil({ ...ends, soon: false }, now),
    "Works until 23 March."
  );
});

const account = (over: Partial<EndsAccount>): EndsAccount => ({
  account: "main",
  how: "sign_in",
  named: false,
  needsPerson: false,
  service: "spotify",
  serviceName: "Spotify",
  title: "ada@example.com",
  ...over,
});
const later = { ...ends, at: "2027-03-20T12:00:00.000Z" };
const said = (accounts: readonly EndsAccount[]) =>
  endsLines(accounts, now).map(
    ({ button, text, who }) =>
      `${who}${text}${button === undefined ? "" : ` [${button}]`}`
  );

test("the list says who stopped first, then who ends, the earliest first", () => {
  assert.deepEqual(
    said([
      account({ ends }),
      account({
        ends: { ...later, open_app: true },
        how: "link",
        service: "whatsapp",
        serviceName: "WhatsApp",
      }),
      account({
        ends: { ...later, latest: true },
        how: "key",
        service: "npm",
        serviceName: "npm",
      }),
      account({
        how: "key",
        needsPerson: true,
        service: "exa",
        serviceName: "Exa",
      }),
    ]),
    [
      "Exa needs a new key. [Sign in again]",
      "npm ends by 20 March. [Sign in again]",
      "WhatsApp: open WhatsApp on your phone before 20 March, or it unlinks this server.",
      "Spotify ends on 23 March. [Sign in again]",
    ]
  );
});

test("an account is named where its service has several, or the person named it", () => {
  const work = account({ account: "work", title: "work" });
  assert.deepEqual(said([account({ needsPerson: true }), work]), [
    "Spotify (ada@example.com) needs you to sign in again. [Sign in again]",
  ]);
  assert.deepEqual(said([{ ...work, ends, named: true }]), [
    "Spotify (work) ends on 23 March. [Sign in again]",
  ]);
});

test("a day that ends every key has no button, since a new one ends then too", () => {
  const final = { ...ends, final: true, instead: "Then use the app." } as const;
  assert.deepEqual(
    said([account({ ends: final, service: "npm", serviceName: "npm" })]),
    ["npm ends on 23 March, and so does a new one. Then use the app."]
  );
});

test("one that works without its app's secret comes after those that stopped, before those that end", () => {
  const secret = {
    give: { button: "Give the secret" },
    what: "secret",
  } as const;
  assert.deepEqual(
    said([
      account({ ends }),
      account({
        service: "music",
        serviceName: "Music",
        wants: { ...secret, works: true },
      }),
      account({
        service: "search",
        serviceName: "Search",
        wants: { what: "payment" },
      }),
      account({ service: "files", serviceName: "Files", wants: secret }),
    ]),
    [
      "Files needs its app's client secret again. [Give the secret]",
      "Search wants a payment before it works again.",
      "Music works for now, but needs its app's client secret again. [Give the secret]",
      "Spotify ends on 23 March. [Sign in again]",
    ]
  );
});

test("one whose APIs are switched off says which, and has the page only where it is known", () => {
  const at = { button: "Switch on", url: "https://example.com/apis" };
  const google = account({ service: "google", serviceName: "Google" });
  const mail = { names: "Gmail", one: true, what: "apis" } as const;
  assert.deepEqual(
    endsLines([{ ...google, wants: { ...mail, at } }], now).map(
      ({ button, text, url }) => ({ button, text, url })
    ),
    [
      {
        button: "Switch on",
        text: " can't use Gmail yet: its API is switched off.",
        url: "https://example.com/apis",
      },
    ]
  );
  assert.deepEqual(
    said([
      {
        ...google,
        wants: { names: "Gmail and Drive", one: false, what: "apis" },
      },
      account({ wants: { ...mail, at, names: "Spotify" } }),
    ]),
    [
      "Google can't use Gmail and Drive yet: their APIs are switched off. Whoever owns its app's project can switch them on.",
      "Spotify can't work yet: its API is switched off. [Switch on]",
    ]
  );
});

test("one whose APIs are switched off says the day it ends too, once that is soon", () => {
  const wants = {
    at: { button: "Switch on", url: "https://example.com/apis" },
    names: "Gmail",
    one: true,
    what: "apis",
  } as const;
  const google = account({ service: "google", serviceName: "Google", wants });
  const off = "Google can't use Gmail yet: its API is switched off.";
  const over = { ...ends, at: "2027-03-01T00:00:00.000Z" };
  for (const [more, line] of [
    [{ ends }, `${off} Its sign-in ends on 23 March. [Switch on]`],
    [{ ends, how: "key" }, `${off} Its key ends on 23 March. [Switch on]`],
    [
      { ends: { ...ends, open_app: true }, how: "link" },
      `${off} Open Google on your phone before 23 March, or it unlinks this server. [Switch on]`,
    ],
    [{ ends: { ...ends, soon: false } }, `${off} [Switch on]`],
    [{ ends: over }, `${off} [Switch on]`],
  ] as const) {
    assert.deepEqual(said([{ ...google, ...more }]), [line]);
  }
});

test("one that only lacks an API comes after those that stopped, before those that end", () => {
  const wants = { names: "Mail", one: true, what: "apis" } as const;
  assert.deepEqual(
    endsLines(
      [
        account({ ends }),
        account({ ends, service: "app", serviceName: "App", wants }),
        account({ needsPerson: true, service: "zoo", serviceName: "Zoo" }),
      ],
      now
    ).map(({ who }) => who),
    ["Zoo", "App", "Spotify"]
  );
});

test("two accounts never read the same, nor a service twice in one name", () => {
  const ada = account({ needsPerson: true, title: "Ada" });
  assert.deepEqual(
    endsLines([ada, { ...ada, account: "work" }], now).map(({ who }) => who),
    ["Spotify (Ada, main)", "Spotify (Ada, work)"]
  );
  const same = { ...ada, title: "Spotify" };
  assert.deepEqual(
    endsLines([same, { ...same, account: "work" }], now).map(({ who }) => who),
    ["Spotify (main)", "Spotify (work)"]
  );
  const second = { ...ada, account: "account-2", title: "Spotify 2" };
  assert.deepEqual(
    endsLines([account({}), second], now).map(({ who }) => who),
    ["Spotify 2"]
  );
  assert.deepEqual(
    endsLines([{ ...ada, named: true, title: "" }], now).map(({ who }) => who),
    ["Spotify"]
  );
});

test("a stored name made from an email isn't said, whatever the others are called", () => {
  const made = {
    account: "ada-example-com",
    made: true,
    needsPerson: true,
  } as const;
  const who = (title: string) =>
    endsLines(
      [account({ ...made, title }), account({ account: "work", title })],
      now
    ).map((line) => line.who);
  assert.deepEqual(who("Spotify"), ["Spotify"]);
  assert.deepEqual(who("Ada"), ["Spotify (Ada)"]);
});

test("an end that is over, or is no date, is not said", () => {
  for (const at of ["2027-03-01T00:00:00.000Z", "2027-99-99"]) {
    assert.deepEqual(said([account({ ends: { ...ends, at } })]), []);
  }
});

test("nothing is asked of an account that works on, or whose sign-in is open", () => {
  assert.deepEqual(
    said([
      account({}),
      account({ account: "far", ends: { ...ends, soon: false } }),
      account({ account: "open", needsPerson: true, signingIn: true }),
    ]),
    []
  );
});

const FOR_GOOD = {
  at: "https://console.cloud.google.com/auth/audience?project=1234567",
  because: "Google ends it after 7 days while your app there is set to Testing",
  fix: "Press Publish app on that page, then sign in here once more. After that it has no such end",
} as const;
const CURE = `${FOR_GOOD.because}. ${FOR_GOOD.fix}.`;
const OPEN = " [Open Google's page]";
const curable = { ...ends, for_good: FOR_GOOD, soon: false };
const google = (over: Partial<EndsAccount> = {}) =>
  account({ service: "google", serviceName: "Google", ...over });

test("an end the person can do away with says why and how, from the first day and never as a chore", () => {
  for (const soon of [false, true]) {
    const one = { ...curable, soon };
    assert.equal(
      endsLine(one, "Google", now),
      `Ends on 23 March. ${CURE}`,
      String(soon)
    );
    assert.deepEqual(said([google({ ends: one })]), [
      `Google ends on 23 March. ${CURE}${OPEN}`,
    ]);
  }
  // Once it is over, its day says nothing any more.
  const over = { ...curable, at: "2027-03-01T00:00:00.000Z" };
  assert.equal(endsLine(over, "Google", now), CURE);
});

test("accounts whose end one page does away with are named in one line, which says why once", () => {
  const lines = endsLines(
    [
      google({ account: "bo", ends: curable, title: "bo@example.com" }),
      google({ ends: { ...curable, at: later.at } }),
      google({ account: "cy", ends: curable, title: "cy@example.com" }),
      google({
        account: "di",
        ends: { ...curable, for_good: { ...FOR_GOOD, at: `${FOR_GOOD.at}8` } },
        title: "di@example.com",
      }),
    ],
    now
  );
  assert.deepEqual(
    lines.map(({ text, who }) => `${who}${text}`),
    [
      `Google (ada@example.com, bo@example.com and cy@example.com): ${CURE}`,
      `Google (di@example.com) ends on 23 March. ${CURE}`,
    ]
  );
  assert.deepEqual(
    lines.map(({ url }) => url),
    [FOR_GOOD.at, `${FOR_GOOD.at}8`]
  );
});

test("accounts of one page say when the first of them ends, once that is soon", () => {
  const soon = { ...curable, soon: true };
  const bo = google({ account: "bo", ends: soon, title: "bo@example.com" });
  const first = google({ ends: { ...soon, at: "2027-03-12T12:00:00.000Z" } });
  assert.deepEqual(said([bo, first]), [
    `Google (ada@example.com and bo@example.com): The next ends on 12 March. ${CURE}${OPEN}`,
  ]);
  // One that is over says no day, and one that isn't soon none yet.
  const over = { ...soon, at: "2027-03-01T00:00:00.000Z" };
  assert.deepEqual(said([{ ...bo, ends: over }, google({ ends: curable })]), [
    `Google (bo@example.com and ada@example.com): ${CURE}${OPEN}`,
  ]);
});

test("one without a name to show goes by its service there, and on a shared screen by a stand-in", () => {
  const nameless = { account: "ada-example-com", ends: curable, title: "" };
  const bo = google({ account: "bo", ends: curable, title: "bo@example.com" });
  const beside = { details: [], tag: "" };
  assert.deepEqual(said([google({ ...nameless, beside }), bo]), [
    `Google (Google and bo@example.com): ${CURE}${OPEN}`,
  ]);
  const live = google({ account: "bo", ends: curable, title: "Account 2" });
  assert.deepEqual(said([google({ ...nameless, made: true }), live]), [
    `Google (Account and Account 2): ${CURE}${OPEN}`,
  ]);
});

test("accounts of several services are told apart by those", () => {
  const cloud = { service: "google-cloud", serviceName: "Google Cloud" };
  assert.deepEqual(
    said([
      google({ ends: curable, title: "Account" }),
      google({ ...cloud, ends: curable, title: "Account" }),
    ]),
    [`Google and Google Cloud: ${CURE}${OPEN}`]
  );
});

test("every account one page helps needs its person, not only the first it names", () => {
  const all = [
    google({ ends: curable }),
    google({ account: "bo", ends: curable, title: "bo@example.com" }),
    google({ account: "cy", title: "cy@example.com" }),
  ].map((shown) => ({ shown }));
  assert.deepEqual(
    askingOf(all).map(({ shown }) => shown.account),
    ["main", "bo"]
  );
});

test("one line of a page names no account that is leaving or signing in, nor a name made from an email", () => {
  const all = [
    google({ ends: curable }),
    google({ account: "bo", ends: curable, leaving: true, title: "bo" }),
    google({ account: "cy", ends: curable, signingIn: true, title: "cy" }),
    google({
      account: "di-example-com",
      ends: curable,
      made: true,
      title: "",
    }),
  ];
  const [line, ...more] = endsLines(all, now);
  assert.deepEqual(more, []);
  assert.deepEqual(line?.cures?.map(({ account: name }) => name).toSorted(), [
    "di-example-com",
    "main",
  ]);
  assert.doesNotMatch(`${line?.who}${line?.text}`, /\bbo\b|\bcy\b|di-example/u);
});

test("an account that stopped says so first, and what does away with it stands right after", () => {
  const over = { ...curable, at: "2027-03-01T00:00:00.000Z" };
  assert.deepEqual(
    said([
      google({ account: "bo", ends: curable, title: "bo@example.com" }),
      google({ ends: over, needsPerson: true }),
      account({ how: "key", needsPerson: true, serviceName: "Zed" }),
    ]),
    [
      "Google (ada@example.com) needs you to sign in again. [Sign in again]",
      `Google (ada@example.com and bo@example.com): ${CURE}${OPEN}`,
      "Zed needs a new key. [Sign in again]",
    ]
  );
});

test("only a page over https is opened, and no other address is said", () => {
  for (const at of [
    "http://example.com/",
    "https://accounts.google.com@example.com/",
    "https://:secret@example.com/",
    "ftp://example.com/",
    "example.com",
    "",
  ]) {
    const [line, ...more] = endsLines(
      [google({ ends: { ...curable, for_good: { ...FOR_GOOD, at } } })],
      now
    );
    assert.deepEqual(more, []);
    assert.equal(line?.url, undefined, at);
    assert.equal(line?.button, undefined, at);
    assert.equal(line?.text, ` ends on 23 March. ${CURE}`);
  }
});
