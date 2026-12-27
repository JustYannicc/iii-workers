import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { run, SiteUnavailable } from "web-sessions/contracts";

import {
  buy,
  follow,
  NotAsAgreed,
  OutcomeUnknown,
  prepare,
  QuoteRefused,
  unfollow,
  UnexpectedPage,
} from "../src/contracts.ts";
import { CALENDAR, EVENT, lumaSite, onLuma } from "./luma-site.ts";

const account = "work";
const approval = ({
  asked,
  quote,
  shows,
  total,
}: typeof prepare.output.Type) => ({ account, asked, quote, shows, total });

const checkout = call(prepare, {
  account,
  action: "buy",
  event_id: EVENT,
  ticket: "Regular",
});

const card = (contents: string) =>
  `<div class="cta-wrapper"><div class="cta">${contents}</div></div>`;

test.for([
  { content: "", done: false },
  { content: "<button aria-busy='true'>You're In</button>", done: false },
  {
    content: "<button>You're In</button>",
    extra: card("<button>Try again</button>"),
    done: false,
  },
  {
    content: "<button>You're In</button>",
    extra: "<p role='alert'>Payment failed</p>",
    done: false,
  },
  { content: "<button>Try again</button>", done: false },
  { content: "<button>Payment failed</button>", done: false },
  { content: "<button>Pending Approval</button>", done: false },
  { content: "<button>Waitlisted</button>", done: false },
  {
    content: "<button>You're In</button><span>Payment pending</span>",
    done: false,
  },
  { content: "<h2>You're In</h2><button>Retry</button>", done: false },
  { content: "<h2>Payment failed</h2><button>You're In</button>", done: false },
  { content: "<h2>You're In</h2><button>Add to Calendar</button>", done: true },
  {
    content: "<button>You're In</button>",
    done: false,
    title: "Another event",
  },
])(
  "checkout checks the approved event and its result (%#)",
  async ({ content, done, title, extra }, { onTestFinished }) => {
    const site = lumaSite();
    const h = await onLuma(
      {
        ...site.pages,
        [`POST /event/${EVENT}/submit`]: () => {
          site.writes.push("pay");
          return `<h1>${title ?? site.page.title}</h1>${card(content)}${extra ?? ""}`;
        },
      },
      ["personal", account]
    );
    onTestFinished(h.close);
    const result = await h.run(
      Effect.gen(function* paying() {
        const prepared = yield* checkout;
        site.page.open = false;
        const first = yield* h.approved(buy, approval(prepared));
        const again = yield* Effect.result(h.approved(buy, approval(prepared)));
        return { first, again };
      })
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(site.writes, ["pay"]);
    assert.ok(
      result.success.again._tag === "Failure" &&
        result.success.again.failure instanceof QuoteRefused
    );
    assert.equal(result.success.first.done, done);
  }
);

test("a failed run reads back a pending payment once without reopening checkout", async ({
  onTestFinished,
}) => {
  const site = lumaSite();
  const h = await onLuma(
    {
      ...site.pages,
      [`POST /event/${EVENT}/submit`]: () => {
        site.writes.push("pay");
        site.page.open = false;
        site.page.button = "Payment pending";
        return { redirect: "https://bank.example.com/confirm" };
      },
    },
    ["personal", account]
  );
  onTestFinished(h.close);
  const result = await h.run(
    Effect.gen(function* paying() {
      const prepared = yield* checkout;
      site.page.open = false;
      return yield* h.approved(buy, approval(prepared));
    })
  );
  assert.deepEqual(site.writes, ["pay"]);
  assert.deepEqual(
    h.seen.filter((r) => r.method === "POST").map((r) => [r.path, r.account]),
    [
      [`/event/${EVENT}/start`, account],
      [`/event/${EVENT}/start`, account],
      [`/event/${EVENT}/submit`, account],
    ]
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown
  );
});

test.for([
  { code: "caller_unanswered", expected: SiteUnavailable },
  { code: "TIMEOUT", expected: OutcomeUnknown },
])(
  "an approved purchase that web-sessions fails with $code says whether it may have happened",
  async ({ code, expected }, { onTestFinished }) => {
    const site = lumaSite();
    let prepared = false;
    let tries = 0;
    const h = await onLuma(site.pages, ["personal", account], (functionId) => {
      if (!prepared || functionId !== run.id) {
        return;
      }
      tries += 1;
      return code;
    });
    onTestFinished(h.close);
    const result = await h.run(
      Effect.gen(function* paying() {
        const quote = yield* checkout;
        prepared = true;
        return yield* h.approved(buy, approval(quote));
      })
    );
    assert.ok(result._tag === "Failure" && result.failure instanceof expected);
    assert.deepEqual(site.writes, []);
    // What the person approved was compared with the page before it: never made again without that.
    assert.equal(tries, 1);
  }
);

const calendar = (label: string, title = "City Tech") =>
  `<h1>${title}</h1><form method="post" action="/calendar/${CALENDAR}/follow">
    <button class="lux-button"><span class="label">${label}</span></button>
  </form>`;

test.for([
  { action: "follow", label: "Pending" },
  { action: "follow", label: "Follow</span><span>pending" },
  { action: "follow", label: "Following" },
  { action: "unfollow", label: "Follow" },
  { action: "unfollow", label: "" },
  { action: "unfollow", label: "Retry" },
  { action: "unfollow", label: "Pending" },
  { action: "unfollow", label: "Following…" },
] as const)(
  "prepare refuses $action when the button says '$label'",
  async ({ action, label }, { onTestFinished }) => {
    const site = lumaSite();
    const h = await onLuma(
      {
        ...site.pages,
        [`/calendar/${CALENDAR}`]: calendar(label),
      },
      [account]
    );
    onTestFinished(h.close);
    const result = await h.run(
      call(prepare, { account, action, calendar_id: CALENDAR })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedPage
    );
    assert.deepEqual(site.writes, []);
  }
);

test.for([
  { action: "follow", label: "Try again", done: false },
  {
    action: "follow",
    label: "Following",
    extra: calendar("Follow"),
    done: false,
  },
  { action: "follow", label: "Following pending", done: false },
  {
    action: "follow",
    label: "Following",
    title: "Other calendar",
    done: false,
  },
  { action: "unfollow", label: "Follow", done: true },
  { action: "unfollow", label: "Following", done: false },
  { action: "unfollow", label: "Follow", title: "Other calendar", done: false },
] as const)(
  "$action checks the calendar and the resulting label '$label' (%#)",
  async (row, { onTestFinished }) => {
    const site = lumaSite();
    const { action, label, done } = row;
    site.page.following = action === "unfollow";
    const h = await onLuma(
      {
        ...site.pages,
        [`POST /calendar/${CALENDAR}/follow`]: () => {
          site.writes.push(action);
          return (
            calendar(label, "title" in row ? row.title : undefined) +
            ("extra" in row ? row.extra : "")
          );
        },
      },
      [account]
    );
    onTestFinished(h.close);
    const result = await h.run(
      Effect.gen(function* change() {
        const prepared = yield* call(prepare, {
          account,
          action,
          calendar_id: CALENDAR,
        });
        return yield* h.approved(
          action === "follow" ? follow : unfollow,
          approval(prepared)
        );
      })
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(site.writes, [action]);
    assert.deepEqual(result.success, { done, page_says: label });
  }
);

test("an unfollow whose approved button changed refuses before the click", async ({
  onTestFinished,
}) => {
  const site = lumaSite();
  site.page.following = true;
  const h = await onLuma(site.pages, [account]);
  onTestFinished(h.close);
  const result = await h.run(
    Effect.gen(function* change() {
      const prepared = yield* call(prepare, {
        account,
        action: "unfollow",
        calendar_id: CALENDAR,
      });
      site.page.following = false;
      return yield* h.approved(unfollow, approval(prepared));
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotAsAgreed);
  assert.deepEqual(site.writes, []);
});

test.for(["Following", "Retry"])(
  "a failed follow reads back '%s' without another click",
  async (label, { onTestFinished }) => {
    const site = lumaSite();
    const h = await onLuma(
      {
        ...site.pages,
        [`/calendar/${CALENDAR}`]: () =>
          calendar(site.writes.length === 0 ? "Follow" : label),
        [`POST /calendar/${CALENDAR}/follow`]: () => {
          site.writes.push("follow");
          return { redirect: "https://example.com/away" };
        },
      },
      [account]
    );
    onTestFinished(h.close);
    const result = await h.run(
      Effect.gen(function* change() {
        const prepared = yield* call(prepare, {
          account,
          action: "follow",
          calendar_id: CALENDAR,
        });
        return yield* h.approved(follow, approval(prepared));
      })
    );
    assert.deepEqual(site.writes, ["follow"]);
    if (label === "Following") {
      assert.ok(result._tag === "Success" && result.success.done);
    } else {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof OutcomeUnknown
      );
    }
  }
);
