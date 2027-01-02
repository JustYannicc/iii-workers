// What a click alone may change where console_changes is small: a comment, labels, who has it and who looks
// at it. Nothing that may start something, nothing on an item that is otherwise by now, not too many at
// once, and each is written down.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { ChangeRefused } from "item-pages/click";
import type { ClicksChange } from "item-pages/click";
import type { Action } from "item-pages/format";
import { stateStandIn } from "item-pages/testing";
import { test } from "vitest";

import { changeItem, listClicks } from "../src/contracts.ts";
import { DOES, SMALL } from "../src/contracts/items-click.ts";
import { issue, ok, user } from "./fixtures.ts";
import {
  detail,
  ISSUE,
  issueAs,
  press,
  readAs,
  theirs,
  thread,
} from "./items-theirs.ts";
import type { Fields } from "./items-world.ts";
import { mine, NAMED, P, somebody, there } from "./own-world.ts";
import type { Answers } from "./own-world.ts";

const PAGE = "browser:tab-1";
const SECRET = "violet-heron-41";
const shared = ok({ ...mine, ci_config_path: "ci/all.yml", forks_count: 2 });
const HERE = "https://gitlab.com/ada/engine/-";
const MR = { ...there, state: "opened", web_url: `${HERE}/merge_requests/12` };
const ISSUE_3 = {
  ...issue,
  assignees: [user],
  author: { ...user, ...somebody },
  description: "It stops.",
  state: "opened",
  web_url: `${HERE}/issues/3`,
};
const BASE: Answers = {
  "/api/v4/users/7": ok({ ...user, bot: false }),
  [NAMED]: shared,
  [P]: shared,
  [`${P}/issues/3`]: ok(ISSUE_3),
  [`${P}/members/all`]: ok([user, somebody]),
  [`${P}/merge_requests/12`]: ok(MR),
};

const page = (
  over: Answers = {},
  {
    caller = PAGE,
    clicks = "small",
    item = detail(),
  }: {
    readonly caller?: string;
    readonly clicks?: ClicksChange;
    readonly item?: Fields;
  } = {}
) => {
  const state = stateStandIn("gitlab");
  const gitlab = theirs(item, { ...BASE, ...over }, thread, {
    caller: { worker: caller },
    clicks,
    state,
  });
  return { ...gitlab, state };
};
type Page = ReturnType<typeof page>;
const wrote = ({ sent }: Page) =>
  sent.filter(
    ({ method, path }) => method !== "GET" && path !== "/api/graphql"
  );
const isClick = ({ function_id }: Action) => function_id === changeItem.id;
const textIn = Schema.decodeUnknownSync(Schema.String);
const doing = ({ input }: Action) => textIn(input.do);

const CALL = {
  body: SECRET,
  do: "mr_comment",
  fixed: {
    account: "home",
    iid: 12,
    project: "ada/engine",
    state_shown: "opened",
    title_now: there.title,
  },
} as const satisfies typeof changeItem.input.Type;
const change = async (
  gitlab: Page,
  input: typeof changeItem.input.Type = CALL
) => await gitlab.run(call(changeItem, input));
const refusedAs = async (
  gitlab: Page,
  code: ChangeRefused["code"],
  input?: typeof changeItem.input.Type
) => {
  const result = await change(gitlab, input);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChangeRefused,
    JSON.stringify(result)
  );
  assert.equal(result.failure.code, code, result.failure.said);
  assert.deepEqual(wrote(gitlab), []);
  return result.failure.said;
};
const listed = async (gitlab: Page) => {
  const result = await gitlab.run(call(listClicks, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("only the small changes are clicks; every other one is as it was, with why", async () => {
  const offered = new Set<string>();
  for (const [item, id] of [
    [detail(), undefined],
    [issueAs(), ISSUE],
  ] as const) {
    const gitlab = page({}, { item });
    const off = page({}, { clicks: "off", item });
    // oxlint-disable-next-line no-await-in-loop -- one item after another.
    const { all } = await readAs(gitlab, id);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const before = await readAs(off, id);
    for (const [at, action] of all.entries()) {
      if (isClick(action)) {
        offered.add(doing(action));
      } else {
        assert.deepEqual(action, before.all[at]);
      }
    }
  }
  assert.deepEqual([...offered].toSorted(), [...SMALL]);
});

test("a small change goes through as the page sends it, and is written down without a word of it", async () => {
  for (const [item, id] of [
    [detail(), undefined],
    [issueAs(), ISSUE],
  ] as const) {
    const gitlab = page({}, { item });
    // oxlint-disable-next-line no-await-in-loop -- one item after another.
    const { all } = await readAs(gitlab, id);
    const small = all.filter(
      (one) => isClick(one) && one.blocked === undefined
    );
    for (const action of small) {
      // oxlint-disable-next-line no-await-in-loop -- one change after another.
      await press(gitlab, action);
    }
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { clicks, held_until } = await listed(gitlab);
    assert.equal(held_until, undefined);
    assert.deepEqual(
      clicks.map((one) => one.do),
      small.map(doing).toReversed()
    );
    assert.ok(clicks.every(({ became }) => became === "done"));
    assert.ok(
      clicks.every(
        (one) =>
          one.id === (id ?? "pull_request:gitlab.com/ada/engine#12") &&
          one.scope === "ada/engine"
      ),
      JSON.stringify(clicks)
    );
  }
  const gitlab = page();
  const result = await change(gitlab);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.equal(wrote(gitlab).length, 1);
  const kept = JSON.stringify([...gitlab.state.held.values()]);
  assert.ok(!kept.includes(SECRET) && !kept.includes(there.title), kept);
});

test("whatever else a call asks for is refused before GitLab is asked anything", async () => {
  for (const does of DOES.filter((one) => !SMALL.some((is) => is === one))) {
    const gitlab = page();
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    const said = await refusedAs(gitlab, "needs_approval", {
      ...CALL,
      do: does,
    });
    assert.match(said, /none of the small changes/u);
    assert.deepEqual(gitlab.sent, []);
    assert.equal(gitlab.state.held.size, 0);
  }
});

const HELPER = {
  "/api/v4/users": ok([{ ...user, id: 9, username: "helper" }]),
};
test("a comment that may be a command, or names what may be no person, needs an approval", async () => {
  for (const body of [
    "Fine.\n /lgtm",
    "> /rebase",
    "$dependabot rebase",
    "!merge",
    "Bors r+",
    "@helper look at this",
    "ask &#64;helper",
    "@all done",
  ]) {
    for (const bot of [true, undefined]) {
      const gitlab = page({
        ...HELPER,
        "/api/v4/users/9": ok({
          ...user,
          id: 9,
          username: "helper",
          ...(bot !== undefined && { bot }),
        }),
      });
      // oxlint-disable-next-line no-await-in-loop -- one after another.
      await refusedAs(gitlab, "needs_approval", { ...CALL, body });
      assert.equal(gitlab.state.held.size, 0, body);
    }
  }
  // GitLab's own commands are refused by the contract, whoever asks.
  await refusedAs(page(), "invalid", { ...CALL, body: "/merge" });
});

test("a comment that names a person goes through", async () => {
  for (const body of [
    "@ada, ready?",
    "See !12 and a/b.",
    "!12 is in, wow!",
    "50 $ and /tmp",
  ]) {
    const gitlab = page();
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const result = await change(gitlab, { ...CALL, body });
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
});

test("a bot is neither given it nor asked for a review by a click", async () => {
  const { body: _, ...rest } = CALL;
  const bot = {
    ...HELPER,
    "/api/v4/users/9": ok({ id: 9, username: "helper", bot: true }),
  };
  await refusedAs(page(bot), "needs_approval", {
    ...rest,
    add_reviewers: ["helper"],
    do: "mr_reviewers",
  });
  await refusedAs(page(bot), "needs_approval", {
    ...rest,
    add_assignees: ["helper"],
    do: "mr_assignees",
  });
});

test("an item that is otherwise by now, or a call that does not say how it was shown, changes nothing", async () => {
  const at = `${P}/merge_requests/12`;
  const { state_shown: _, ...unsaid } = CALL.fixed;
  await refusedAs(page(), "changed", { ...CALL, fixed: unsaid });
  for (const now of [
    { state: "merged" },
    { state: "closed" },
    { iid: 13 },
    { web_url: "https://gitlab.com/else/where/-/merge_requests/12" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(page({ [at]: ok({ ...MR, ...now }) }), "changed");
  }
});

const entry = (at: number, n: number, isSmall = true) => ({
  at,
  became: "done",
  do: "mr_comment",
  isSmall,
  n,
});
const filled = (entries: readonly Schema.Json[], held_until = 0) => {
  const gitlab = page();
  gitlab.state.held.set("made", { entries, held_until, next: 100 });
  return gitlab;
};
const MINUTE = 60_000;

test("after twenty within ten minutes each needs an approval, for an hour", async () => {
  const now = Date.now();
  const twenty = Array.from({ length: 20 }, (_, n) =>
    entry(now - 9 * MINUTE, n)
  );
  const gitlab = filled(twenty);
  await refusedAs(gitlab, "needs_approval");
  const { held_until } = await listed(gitlab);
  const until = Date.parse(held_until ?? "");
  assert.ok(until > now + 59 * MINUTE && until < now + 61 * MINUTE, held_until);
  // Nobody makes it longer by going on.
  await refusedAs(gitlab, "needs_approval");
  const later = await listed(gitlab);
  assert.equal(later.held_until, held_until);
  // Nineteen, or twenty that are older, or an hour that is over: it goes on.
  for (const fine of [
    filled(twenty.slice(1)),
    filled(Array.from({ length: 20 }, (_, n) => entry(now - 11 * MINUTE, n))),
    filled([], now - 1),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const result = await change(fine);
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
  await refusedAs(filled([], now + MINUTE), "needs_approval");
});

test("what cannot be written down is not done, and what GitLab refuses is said to have failed", async () => {
  for (const clicks of ["small", "all"] as const) {
    const gitlab = page({}, { clicks });
    gitlab.state.isAway = true;
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(gitlab, "unavailable");
  }
  const gitlab = page({
    [`PUT ${P}/merge_requests/12`]: { body: { message: "no" }, status: 403 },
  });
  const { body: _, ...rest } = CALL;
  const refused = await change(gitlab, {
    ...rest,
    add_labels: ["urgent"],
    do: "mr_labels",
  });
  assert.equal(refused._tag, "Failure");
  const { clicks } = await listed(gitlab);
  assert.deepEqual(
    clicks.map(({ became }) => became),
    ["failed"]
  );
});

test("with all turned on a big change is written down too, and not counted among the small ones", async () => {
  const gitlab = page({}, { clicks: "all" });
  const { all } = await readAs(gitlab);
  const close = all.find((one) => isClick(one) && doing(one) === "mr_close");
  assert.ok(close !== undefined);
  await press(gitlab, close);
  const { clicks } = await listed(gitlab);
  assert.deepEqual(
    clicks.map((one) => [one.do, one.label, one.became]),
    [["mr_close", "!12", "done"]]
  );
});

test("nobody but the page reads what was changed", async () => {
  const gitlab = page({}, { caller: "harness" });
  const result = await gitlab.run(call(listClicks, {}));
  assert.equal(result._tag, "Failure");
});
