// Where the links in an event's description and place lead is in the line, for few guests and for many:
// guests get the description as HTML, where the words of a link can name another place.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  createAnyEvent,
  describeCreateAny,
  describeUpdateAny,
} from "../src/contracts.ts";
import { AS_IT_IS, lineOf, linesOf } from "./approvals.ts";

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
    /LINKS TO meet\.example\.net, /u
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
