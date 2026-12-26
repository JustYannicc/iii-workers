// Where the links in an event's description and place lead is in the line, for few guests and for many:
// guests get the description as HTML, where the words of a link can name another place.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  createAnyEvent,
  describeCreateAny,
  describeDuplicateAny,
  describeUpdateAny,
  duplicateAnyEvent,
  getEvent,
  NotWhatWasApproved,
  updateAnyEvent,
} from "../src/contracts.ts";
import {
  allowed,
  AS_IT_IS,
  lineOf,
  linesOf,
  runs,
  untyped,
} from "./approvals.ts";
import { MET, RIGHTS_NOW, there } from "./there.ts";

const party = {
  account: "work",
  attendees: ["bo@example.com"],
  calendar_name: "Team",
  end: "2026-12-10T12:00",
  public_calendar: false,
  start: "2026-12-10T11:00",
  summary: "Party",
  time_zone: "America/Chicago",
};
const change = {
  calendar_name: "Team",
  guests_now: 0,
  id: "e1",
  organizer_now: null,
  public_calendar: false,
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  summary_now: "Plants",
  version: AS_IT_IS,
};
const link = (href: string, words: string) => `<a href="${href}">${words}</a>`;
const FALSE_LINK = link("https://other.example.net/x", "login.example.com");
const SHOWN_AS =
  /LINKS TO other\.example\.net \(SHOWN AS "login\.example\.com"\)/u;
const LONG = "Bring gloves and a spade. ".repeat(40);
const many = (count: number) =>
  Array.from({ length: count }, (_, at) => `person.number${at}@example.com`);

test("a link whose words name another place is in every form of the line", async () => {
  for (const event of [
    { ...party, description: FALSE_LINK },
    { ...party, description: `${LONG}${FALSE_LINK}`, location: LONG },
    { ...party, attendees: many(6), description: `${LONG}${FALSE_LINK}` },
    { ...party, attendees: many(80), description: `${LONG}${FALSE_LINK}` },
    {
      ...party,
      attendees: many(80),
      description: `${LONG}${FALSE_LINK}`,
      location: LONG,
    },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const line = await lineOf(describeCreateAny, event);
    assert.ok(line.length <= 256, line);
    assert.match(line, SHOWN_AS);
  }
  assert.match(
    await lineOf(describeUpdateAny, { ...change, description: FALSE_LINK }),
    SHOWN_AS
  );
});

test("other links are named as far as there is room, those of the place too, and then counted", async () => {
  const description = "abcd"
    .split("")
    .map((each) => link(`https://${each}.example.net`, "here"))
    .join(" ");
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      location: "https://meet.example.net/garden",
    }),
    /LINKS TO meet\.example\.net\b/u
  );
  assert.match(
    await lineOf(describeCreateAny, { ...party, description }),
    /, description, LINKS TO a\.example\.net and 3 more, /u
  );
  assert.match(
    await lineOf(describeUpdateAny, { ...change, description }),
    /LINKS TO a\.example\.net, b\.example\.net, c\.example\.net and 1 more/u
  );
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      attendees: many(80),
      description: `${LONG}${description}`,
      location: LONG,
      summary: LONG,
    }),
    /4 LINKS/u
  );
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      description: `${link("https://ex\u0430mple.com", "here")} ${link("sms:123", "text us")}`,
    }),
    /LINKS TO ".*\(.*CYRILLIC \u0430\), OPENS AN APP: "sms:123"/u
  );
  assert.doesNotMatch(
    await lineOf(describeCreateAny, { ...party, description: LONG }),
    /LINK/u
  );
});

test("an event with more false links than a line holds is refused, and its line says so", async () => {
  const description = Array.from({ length: 7 }, (_, at) =>
    link(`https://other-place-${at}.example.net`, `login${at}.example.com`)
  ).join(" ");
  const event = { ...party, description };
  assert.match(await lineOf(describeCreateAny, event), /refused/iu);
  const take = Schema.decodeUnknownResult(createAnyEvent.input);
  assert.equal(take(event)._tag, "Failure");
  assert.equal(take({ ...event, description: FALSE_LINK })._tag, "Success");
});

test("links through one host are said once, and a phone number is no odd place", async () => {
  const counted = Array.from({ length: 12 }, (_, at) =>
    link(`https://click.example.net/${at}`, `shop${at}.example.com`)
  ).join(" ");
  for (const attendees of [party.attendees, many(80)]) {
    assert.match(
      // oxlint-disable-next-line no-await-in-loop -- one event after the other.
      await lineOf(describeCreateAny, {
        ...party,
        attendees,
        description: counted,
      }),
      /LINKS TO click\.example\.net \(SHOWN AS 12 OTHER ADDRESSES\)/u
    );
  }
  assert.match(
    await lineOf(describeCreateAny, {
      ...party,
      description: `${link("tel:+41441234567", "Call")} ${link("https://a.example.net", "here")}`,
    }),
    /LINKS TO a\.example\.net(?:, tel:\+41441234567| and 1 more), /u
  );
});

/** A link through each of these hosts, all shown as others. */
const through = (hosts: readonly string[]) =>
  hosts
    .map((host, at) => link(`https://${host}/x`, `shop${at}.example.com`))
    .join(" ");

test("many guests and several places shown as others fit, those of one forwarding service together", async () => {
  const party80 = { ...party, attendees: many(80), location: LONG };
  assert.match(
    await lineOf(describeCreateAny, {
      ...party80,
      description: through(["click.example.net", "news.example.org"]),
    }),
    /LINKS SHOWN AS OTHERS TO click\.example\.net, news\.example\.org, /u
  );
  const safe = ["eur01", "eur02", "nam01", "nam02"].map(
    (at) => `${at}.go.safelinks.example.net`
  );
  for (const attendees of [party.attendees, many(6), many(80)]) {
    assert.match(
      // oxlint-disable-next-line no-await-in-loop -- one event after the other.
      await lineOf(describeCreateAny, {
        ...party,
        attendees,
        description: through(safe),
      }),
      /LINKS SHOWN AS OTHERS TO 4 HOSTS AT safelinks\.example\.net, /u
    );
  }
});

test("a file's title is the words of its link", async () => {
  const file_url = "https://other.example.net/x";
  for (const attendees of [party.attendees, many(80)]) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const [named = "", honest = ""] = await linesOf(
      describeCreateAny,
      ["login.example.com", "Minutes.pdf"].map((title) => ({
        ...party,
        attachments: [{ file_url, title }],
        attendees,
      }))
    );
    assert.match(
      named,
      /LINKS TO other\.example\.net \(SHOWN AS (?:"login\.example\.com"|ANOTHER)\)/u
    );
    assert.doesNotMatch(honest, /LINK/u);
  }
});

/** An event with two guests and a link that says another place, as Google has it. */
const LINKED = {
  ...MET,
  attachments: [
    { fileUrl: "https://other.example.net/1", title: "drive.example.com" },
    { fileUrl: "https://files.example.net/2", title: "Minutes.pdf" },
  ],
  description: `${LONG}${FALSE_LINK}`,
  location: "https://meet.example.net/garden",
};
const links_now = {
  description: [{ place: "other.example.net", shown_as: "login.example.com" }],
  files: [
    { place: "other.example.net", shown_as: "drive.example.com" },
    { place: "files.example.net" },
  ],
  location: [{ place: "meet.example.net" }],
};
/** A mail link that writes to more people than it says. */
const MAIL = link("mailto:bo@example.com?cc=cy@example.org", "bo@example.com");
const MAIL_NOW = [
  { place: "bo@example.com" },
  { place: "cy@example.org", unseen: true as const },
];
const inviting = {
  ...change,
  ...RIGHTS_NOW,
  add_guests: ["di@example.com"],
  guests_now: 2,
  links_now,
};
const copying = {
  ...change,
  ...RIGHTS_NOW,
  guests_now: 2,
  links_now,
  public_destination: false,
  public_details: false,
};
const { public_calendar: _, ...duplicating } = copying;

test("reading an event says where its links lead, as a call that shows it to more people takes it", async () => {
  const event = { ...LINKED, description: `${LINKED.description} ${MAIL}` };
  const { result } = await runs(getEvent, { id: "e1" }, there({ event }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.links, {
    ...links_now,
    description: [...links_now.description, ...MAIL_NOW],
  });
});

test("who is added to an event, or invited to its copy, gets its old links, so the line says them", async () => {
  const FALSE = { ...links_now, files: [], location: [] };
  const BOTH =
    /LINKS TO other\.example\.net \(SHOWN AS (?:"login\.example\.com", "drive\.example\.com"|2 OTHER ADDRESSES)\)(?:,| and)/u;
  for (const [input, line] of [
    [inviting, BOTH],
    [{ ...inviting, links_now: FALSE }, SHOWN_AS],
    [
      {
        ...inviting,
        add_guests: many(80),
        links_now: {
          ...FALSE,
          description: [...FALSE.description, ...MAIL_NOW.slice(1)],
        },
      },
      /LINKS TO other\.example\.net \(SHOWN AS ANOTHER\), cy@example\.org/u,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    assert.match(await lineOf(describeUpdateAny, input), line);
  }
  const copied = await lineOf(describeDuplicateAny, duplicating);
  assert.match(copied, BOTH);
  // Behind whom it invites, who are the guests and not the links.
  assert.match(copied, /INVITING them, who may invite(?: others)?, LINKS TO/u);
  // A file is named by its place, whatever its title is.
  const event = {
    ...MET,
    attachments: [{ fileUrl: "https://files.example.net/2", title: "Agenda" }],
  };
  const { result } = await runs(getEvent, { id: "e1" }, there({ event }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(
    await lineOf(describeUpdateAny, {
      ...inviting,
      links_now: result.success.links,
    }),
    /LINKS TO files\.example\.net\b/u
  );
  // What the call replaces is not what they get.
  const replaced = await lineOf(describeUpdateAny, {
    ...inviting,
    attachments: [],
    description: "Bring gloves",
  });
  assert.match(replaced, /LINKS TO meet\.example\.net\b/u);
  assert.doesNotMatch(replaced, /other\.example/u);
});

test("an event whose links lead elsewhere than the call says is left alone, and a call without them is refused", async () => {
  const google = there({ event: LINKED });
  const less = { ...links_now, location: [] };
  for (const [contract, input] of [
    [untyped(updateAnyEvent), inviting],
    [untyped(duplicateAnyEvent), duplicating],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other: they share the stand-in gate.
    const held = await allowed(contract, input, google);
    assert.equal(held.changes.length, 1, String(held.failure));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const other = await allowed(
      contract,
      { ...input, links_now: less },
      google
    );
    assert.ok(
      other.failure instanceof NotWhatWasApproved &&
        other.failure.reason === "links",
      String(other.failure)
    );
    assert.deepEqual(other.changes, []);
    const { links_now: _links, ...without } = input;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const silent = await runs(contract, without, google);
    assert.match(String(silent.failure), /give links_now, the links of/u);
    assert.deepEqual(silent.changes, []);
  }
});
