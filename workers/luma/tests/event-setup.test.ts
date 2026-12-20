import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addWatch,
  calendarEvents,
  cancelRegistration,
  check,
  myTicket,
  prepare,
  register,
} from "../src/contracts.ts";
import { city, deliver, worker } from "./alert-worker.ts";
import { ics, luma, ok, text } from "./fixtures.ts";
import { EVENT, lumaSite, onLuma } from "./luma-site.ts";

const meetup = {
  id: EVENT,
  start: "20990110T180000Z",
  end: "20990110T200000Z",
  name: "Winter meetup",
};
const canceled = ics([meetup]).replace("STATUS:TENTATIVE", "STATUS:cancelled");

test("a Discover baseline stays quiet and only a new active match alerts", async () => {
  let body = ics([]);
  const feed = luma(
    (request) =>
      request.path === "/ics/get"
        ? text(ics([]))
        : ok({ entries: [], has_more: false }),
    { web: () => ({ body, status: 200 }) }
  );
  const result = await feed.run(
    Effect.gen(function* discover() {
      yield* call(addWatch, { id: city.id });
      yield* call(check, {});
      body = canceled;
      yield* call(check, {});
      assert.deepEqual(feed.raised, []);
      body = ics([meetup]);
      const { events } = yield* call(calendarEvents, { calendar_id: city.id });
      yield* call(check, {});
      yield* call(check, {});
      return events;
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success[0]?.event_id, EVENT);
  const [addition] = feed.raised;
  assert.ok(addition);
  assert.equal(addition.kind, "event.added");
  assert.equal(addition.event.id, EVENT);
  assert.equal(feed.raised.length, 1);
  const alerts = worker({
    interests: ["winter meetup"],
    on: true,
    sources: [city.id],
  });
  await alerts.run(deliver(addition));
  await alerts.run(deliver(addition));
  assert.deepEqual(
    alerts.notices.map((notice) => notice.title),
    ["Luma · Winter meetup"]
  );
});

test.each([
  { id: "cal-Club", expected: ["event.canceled"], hour: 17 },
  { id: city.id, expected: ["event.left"], hour: 17 },
  { id: city.id, expected: [], hour: 19 },
])(
  "a cancelled event supersedes pending alerts on $id at $hour:00",
  async ({ id, expected, hour }) => {
    let body = ics([]);
    let refuse = true;
    const feed = luma(
      (request) =>
        request.path === "/ics/get"
          ? text(ics([]))
          : ok({ entries: [], has_more: false }),
      {
        web: () => ({ body, status: 200 }),
        now: Date.UTC(2099, 0, 10, hour),
        raiseFails: () => (refuse ? "FORBIDDEN" : undefined),
      }
    );
    const result = await feed.run(
      Effect.gen(function* looks() {
        yield* call(addWatch, { id });
        yield* call(check, {});
        body = ics([meetup]);
        const added = yield* call(check, {});
        assert.equal(added.skipped.length, 1);
        body = ics([{ ...meetup, location: "New room" }]);
        const changed = yield* call(check, {});
        assert.equal(changed.skipped.length, 2);
        refuse = false;
        body = canceled;
        yield* call(check, {});
        yield* call(check, {});
      })
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      feed.raised.map((change) => change.kind),
      expected
    );
  }
);

const account = "work";
const ticket = (name: string) =>
  call(myTicket, { account: name, event_id: EVENT });

const approval = ({
  asked,
  quote,
  shows,
  total,
}: typeof prepare.output.Type) => ({ account, asked, quote, shows, total });

test("the named guest can confirm and cancel a free registration with separate approvals", async ({
  onTestFinished,
}) => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(
    {
      ...site.pages,
      [`/event/${EVENT}`]: (request) =>
        request.account === "personal"
          ? '<div class="cta-wrapper">Waitlisted</div>'
          : site
              .eventPage()
              .replace(
                "<button>You're In</button>",
                "<span role='status'>You're In</span><button>Add to Calendar</button>"
              )
              .replace(
                "<button>Register</button>",
                "<span>Free</span><button>Register</button>"
              ),
    },
    ["personal", account]
  );
  onTestFinished(h.close);
  const result = await h.run(
    Effect.gen(function* guest() {
      assert.equal((yield* ticket("personal")).status, "Waitlisted");
      const join = yield* call(prepare, {
        account,
        action: "register",
        event_id: EVENT,
        ticket: "General",
      });
      assert.deepEqual(site.writes, []);
      assert.ok((yield* h.approved(register, approval(join))).done);
      assert.equal(
        (yield* ticket(account)).status,
        "You're In Add to Calendar"
      );
      const leave = yield* call(prepare, {
        account,
        action: "cancel",
        event_id: EVENT,
      });
      assert.deepEqual(site.writes, ["register"]);
      assert.ok((yield* h.approved(cancelRegistration, approval(leave))).done);
      assert.equal((yield* ticket(account)).status, "Free Register");
      assert.equal((yield* ticket("personal")).status, "Waitlisted");
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(site.writes, ["register", "cancel"]);
  assert.deepEqual(
    h.seen
      .filter((request) => request.method === "POST")
      .map((request) => request.account),
    [account, account, account]
  );
});

test.for([
  { action: "register", status: false },
  { action: "cancel", status: false },
  { action: "cancel", status: true },
] as const)(
  "a changed button alone cannot confirm $action (separate status: $status)",
  async ({ action, status }, { onTestFinished }) => {
    const site = lumaSite();
    site.page.flow = "one-click";
    site.page.button = action === "register" ? "One-Click RSVP" : "You're In";
    const last = action === "register" ? "start" : "cancelled";
    const h = await onLuma(
      {
        ...site.pages,
        [`/event/${EVENT}`]: () =>
          status
            ? site
                .eventPage()
                .replace(
                  "<button>Try again</button>",
                  "<h2>Try again</h2><button>Register</button>"
                )
            : site.eventPage(),
        [`POST /event/${EVENT}/${last}`]: () => {
          site.page.confirming = false;
          site.page.button = "Try again";
          return { redirect: `/event/${EVENT}` };
        },
      },
      [account]
    );
    onTestFinished(h.close);
    const result = await h.run(
      Effect.gen(function* uncertain() {
        const input = { account, action, event_id: EVENT };
        const prepared = yield* call(
          prepare,
          action === "register" ? { ...input, ticket: "General" } : input
        );
        return yield* h.approved(
          action === "register" ? register : cancelRegistration,
          approval(prepared)
        );
      })
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, {
      done: false,
      page_says: status ? "Try again Register" : "Try again",
    });
  }
);
