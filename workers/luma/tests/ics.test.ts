// Reading Luma's iCal feeds: folded lines, escapes, the event id in the UID, the page link in the
// description, zoned and all-day times, and the window a list asks for.
import assert from "node:assert/strict";

import { test } from "vitest";

import { parseFeed, timeOf, within } from "../src/ics.ts";
import { ics } from "./fixtures.ts";

test("a Luma event reads with its id, link, place and UTC times", () => {
  const {
    events: [event],
  } = parseFeed(
    ics([
      {
        end: "20270115T210000Z",
        id: "evt-Meetup1",
        location: "Main Hall\\, Example Street 1\\, Example City",
        name: "Winter meetup",
        start: "20270115T180000Z",
      },
    ])
  );
  assert.deepEqual(event, {
    description:
      "Get up-to-date information at: https://luma.com/meetup1\n\nAddress:\nSomewhere",
    end_at: "2027-01-15T21:00:00.000Z",
    event_id: "evt-Meetup1",
    location: "Main Hall, Example Street 1, Example City",
    name: "Winter meetup",
    start_at: "2027-01-15T18:00:00.000Z",
    status: "TENTATIVE",
    // check-public: allow-next-line Luma's UID format, not an address
    uid: "evt-Meetup1@events.lu.ma",
    url: "https://luma.com/meetup1",
  });
});

test("a time in a named zone becomes UTC, on either side of a daylight-saving change", () => {
  const winter = timeOf({
    params: { TZID: "America/Chicago" },
    value: "20270115T180000",
  });
  const summer = timeOf({
    params: { TZID: "America/Chicago" },
    value: "20270715T180000",
  });
  assert.equal(winter, "2027-01-16T00:00:00.000Z");
  assert.equal(summer, "2027-07-15T23:00:00.000Z");
  assert.equal(
    timeOf({ params: { VALUE: "DATE" }, value: "20270115" }),
    "2027-01-15"
  );
  assert.equal(timeOf({ params: {}, value: "not a time" }), null);
});

test("a parameter with a colon in quotes does not split the value", () => {
  const {
    events: [event],
  } = parseFeed(
    [
      "BEGIN:VEVENT",
      "DTSTART:20270115T180000Z",
      // check-public: allow-next-line Luma's UID format, not an address
      "UID:evt-A1@events.lu.ma",
      // check-public: allow-next-line Luma's public sender of calendar invitations
      'ORGANIZER;CN="Host: Name":MAILTO:calendar-invite@lu.ma',
      "SUMMARY:A",
      "END:VEVENT",
    ].join("\n")
  );
  assert.equal(event?.event_id, "evt-A1");
  assert.equal(event?.end_at, null);
});

test("a window keeps events still running or to come, sorted by start", () => {
  const { events } = parseFeed(
    ics([
      {
        end: "20270301T200000Z",
        id: "evt-Late",
        name: "Late",
        start: "20270301T180000Z",
      },
      {
        end: "20261201T200000Z",
        id: "evt-Past",
        name: "Past",
        start: "20261201T180000Z",
      },
      {
        end: "20270201T200000Z",
        id: "evt-Soon",
        name: "Soon",
        start: "20270201T180000Z",
      },
    ])
  );
  const now = new Date("2027-01-01T00:00:00Z");
  assert.deepEqual(
    within(events, {}, now).map((e) => e.event_id),
    ["evt-Soon", "evt-Late"]
  );
  assert.deepEqual(
    within(events, { before: "2027-02-15T00:00:00Z" }, now).map(
      (e) => e.event_id
    ),
    ["evt-Soon"]
  );
});
