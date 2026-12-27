// The event for pages: at once after a change made here, from a look at the projects somebody observes,
// and nothing asked of GitLab while nobody does.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  api,
  editComment,
  Failure,
  listItems,
  lookForChanges,
  rebaseMr,
  replyMrAny,
  reviewMr,
} from "../src/contracts.ts";
import { wants } from "../src/contracts/items-change.ts";
import type { ChangeArgs } from "../src/contracts/items-change.ts";
import { lookAtIssue } from "../src/issue-watch.ts";
import { lookAtMr } from "../src/mr-watch.ts";
import { mrAt, write } from "../src/requests.ts";
import { changeEngine } from "./change-engine.ts";
import type { ChangeOptions } from "./change-engine.ts";
import {
  discussion,
  fromSession,
  gate,
  headOf,
  issue,
  mergeRequest,
  note,
  ok,
  SESSION,
  versionOf,
} from "./fixtures.ts";
import { as, data, list, mrNode } from "./items-world.ts";
import { answering, HEAD, onMr, P, there as onceThere } from "./own-world.ts";
import { fileOf, TWENTY } from "./work-world.ts";

const SHOP = { host: "gitlab.com", scope: "acme/shop" };
const WORK = { host: "git.example.com", scope: "acme/shop" };
const T0 = "2026-12-20T10:00:00.000Z";
const T1 = "2026-12-20T10:09:30.000Z";
const GONE: Answer = { body: {}, status: 404 };

interface Row {
  readonly id: number;
  readonly iid: number;
  readonly state: string;
  updated_at: string;
}
const row = (iid: number, updated_at = T0): Row => ({
  id: 1000 + iid,
  iid,
  state: "opened",
  updated_at,
});

/** GitLab's REST list of one project: `updated_after` includes its own time. */
const listing = (rows: readonly Row[], { query = {} }: Sent): Answer => {
  const after = query.updated_after ?? "";
  const size = Number(query.per_page ?? 20);
  const page = Number(query.page ?? 1);
  const found = rows.filter(({ updated_at }) => updated_at >= after);
  return {
    ...ok(found.slice((page - 1) * size, page * size)),
    headers: {
      date: "Sun, 20 Dec 2026 10:10:00 GMT",
      "x-next-page": found.length > page * size ? String(page + 1) : "",
      "x-per-page": String(size),
    },
  };
};

const world = (options: ChangeOptions) => {
  const made = changeEngine(options);
  const look = async () => await made.run(call(lookForChanges, {}));
  return {
    ...made,
    look,
    /** A look once every list is due again, on the test's clock. */
    lookAgain: async () => {
      await made.later(121);
      const looked = look();
      await made.later(5);
      await looked;
    },
  };
};
const MRS = ["pull_request"] as const;
const toldOf = ({ raised }: ReturnType<typeof world>) =>
  raised.flatMap(({ items }) => items);

test("a look tells what changed in a project since the last one, once", async () => {
  const rows = [row(12), row(13)];
  const observer = { kinds: MRS, places: [SHOP] };
  const there = world({
    answer: (sent) => listing(rows, sent),
    observers: () => [observer, observer],
    withClock: true,
  });
  await there.lookAgain();
  // Two pages observe the same project: it is one question, and only to its own GitLab.
  assert.deepEqual(
    there.sent.map(({ account, path }) => [account, path]),
    [["home", "/api/v4/projects/acme%2Fshop/merge_requests"]]
  );
  assert.deepEqual(there.raised, []);
  rows[0] = row(12, T1);
  await there.lookAgain();
  await there.lookAgain();
  assert.deepEqual(
    there.raised.map(({ by, items, places }) => ({ by, items, places })),
    [
      {
        by: "service",
        items: ["pull_request:gitlab.com/acme/shop#12"],
        places: [SHOP],
      },
    ]
  );
});

test("while nobody observes it, GitLab is asked nothing", async () => {
  const there = world({ answer: () => GONE });
  await there.look();
  assert.deepEqual(there.sent, []);
});

test("only the worker itself can call the look", () => {
  assert.equal(lookForChanges.private, true);
});

/** Any change through this worker: they all go to GitLab this way. */
const change = defineFunction({
  description: "Changes a merge request.",
  error: Failure,
  id: "test::change",
  input: Schema.Struct({ project: Schema.String }),
  output: Schema.Json,
});
const changeLive = implement(change, ({ project }) =>
  write("home", "PUT", mrAt(project, 12), Schema.Json, { title: "x" })
);

const mine = () => {
  const none = list([]);
  return data({
    currentUser: {
      assignee: none,
      author: list([mrNode(12)]),
      review: none,
    },
  });
};
const askedOf = ({ sent }: ReturnType<typeof world>, end: string) =>
  sent.filter(({ path }) => path.endsWith(end)).length;

test("a change made here is told at once, and what was read before is asked again", async () => {
  const there = world({
    answer: ({ method, path }) => {
      if (path === "/api/graphql") {
        return mine();
      }
      return method === "GET" ? GONE : ok({});
    },
    isRunning: true,
    more: serve(changeLive),
    observers: () => [{ places: [SHOP] }],
  });
  const read = async () =>
    await there.run(call(listItems, { kind: "pull_request" }));
  await read();
  await read();
  // One question for each of the two accounts.
  assert.equal(askedOf(there, "/graphql"), 2);
  await there.run(call(change, { project: "acme/shop" }));
  const told = await there.heard;
  assert.equal(told.by, "worker");
  assert.deepEqual(told.items, ["pull_request:gitlab.com/acme/shop#12"]);
  assert.deepEqual(told.places, [SHOP]);
  await read();
  assert.equal(askedOf(there, "/graphql"), 4);
});

test("an answer in a thread is told, though it changes nothing else", async () => {
  const input = {
    account: "home",
    body: "Because.",
    discussion_id: discussion.id,
    iid: 12,
    project: "acme/shop",
    thread_author: "ada",
    thread_starts_with: "Why this?",
    title_now: mergeRequest.title,
  };
  const there = world({
    answer: ({ path }) =>
      path.endsWith("/merge_requests/12") ? ok(mergeRequest) : ok(discussion),
    isRunning: true,
    more: serve(gate.consume),
    observers: () => [{ kinds: ["issue"], places: [SHOP] }],
  });
  gate.allow(replyMrAny, input, SESSION);
  await there.run(call(replyMrAny, input, fromSession));
  const told = await there.heard;
  assert.deepEqual(told.items, ["pull_request:gitlab.com/acme/shop#12"]);
});

test("gitlab::api tells of a change of an item too", async () => {
  const input = {
    account: "home",
    method: "POST",
    now: { "merge request": mergeRequest.title },
    path: "/api/v4/projects/acme%2Fshop/merge_requests/12/subscribe",
  } as const;
  const there = world({
    answer: () => ok(mergeRequest),
    isRunning: true,
    more: serve(gate.consume),
    observers: () => [{ kinds: ["issue"], places: [SHOP] }],
  });
  gate.allow(api, input, SESSION);
  await there.run(call(api, input, fromSession));
  const told = await there.heard;
  assert.deepEqual(told.items, ["pull_request:gitlab.com/acme/shop#12"]);
});

const DRAFT_NOTES =
  "/api/v4/projects/acme%2Fshop/merge_requests/12/draft_notes";
test("a draft published through gitlab::api is told, one that is only written or refused is not", async () => {
  let status = 200;
  const there = world({
    answer: ({ method, path }) => {
      if (method !== "GET") {
        return { ...ok({ id: 5 }), status };
      }
      return ok(path.endsWith("/5") ? { note: "Why?" } : mergeRequest);
    },
    isRunning: true,
    more: serve(gate.consume),
    observers: () => [{ kinds: ["issue"], places: [SHOP] }],
  });
  const send = async (input: typeof api.input.Type) => {
    gate.allow(api, input, SESSION);
    const result = await there.run(
      Effect.result(call(api, input, fromSession))
    );
    assert.equal(result._tag, "Success", JSON.stringify(result));
    await there.run(Effect.sleep("20 millis"));
    return toldOf(there).length;
  };
  const mr = { "merge request": mergeRequest.title };
  const written = await send({
    account: "home",
    body: { note: "Why?" },
    method: "POST",
    now: mr,
    path: DRAFT_NOTES,
  });
  assert.equal(written, 0);
  const publish = {
    account: "home",
    method: "PUT",
    now: { ...mr, draft: "Why?" },
    path: `${DRAFT_NOTES}/5/publish`,
  } as const;
  status = 403;
  assert.equal(await send(publish), 0);
  status = 500;
  assert.equal(await send(publish), 1);
  status = 200;
  assert.equal(await send(publish), 2);
  assert.deepEqual(
    toldOf(there).at(-1),
    "pull_request:gitlab.com/acme/shop#12"
  );
});

test("a change GitLab did not say it made is told, one it refused is not", async () => {
  let status = 403;
  const there = world({
    answer: ({ method }) => (method === "GET" ? GONE : { body: {}, status }),
    isRunning: true,
    more: serve(changeLive),
    observers: () => [{ kinds: ["issue"], places: [SHOP] }],
  });
  const send = async () => {
    const result = await there.run(
      Effect.result(call(change, { project: "acme/shop" }))
    );
    assert.equal(result._tag, "Failure");
    await there.run(Effect.sleep("20 millis"));
    return toldOf(there).length;
  };
  assert.equal(await send(), 0);
  status = 502;
  assert.equal(await send(), 1);
});

const ENGINE = "pull_request:gitlab.com/ada/engine#12";
/** What pages are told of a change in the person's own project, once it is made. */
const toldAfter = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  answer: (sent: Sent) => Answer
) => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer,
    isRunning: true,
    observers: () => [{ kinds: ["issue"], places: [SHOP] }],
  });
  const result = await there.run(Effect.result(call(contract, input)));
  const isWritten = there.sent.some(({ method }) => method !== "GET");
  assert.ok(isWritten, JSON.stringify(result));
  await there.heard;
  await there.run(Effect.sleep("20 millis"));
  return toldOf(there);
};
const MR_THERE = `${P}/merge_requests/12`;
const TWO = [1, 2].map((new_line) => ({
  body: "Here.",
  on: { head_sha: headOf(2), new_line, path: "src/a.ts", version: "2" },
}));
const DRAFTS = {
  [`${MR_THERE}/draft_notes`]: ok([]),
  [`${MR_THERE}/versions`]: ok([versionOf(2)]),
  [`${MR_THERE}/versions/2`]: ok({ diffs: [fileOf(TWENTY)] }),
};
const COMMENT = {
  ...onMr,
  account: "home",
  body: "Looks good now",
  comment_id: 1127,
  kind: "merge_request",
  was: note.body,
} as const;

test("a review is told once, however many comments it has, also when it does not go out", async () => {
  const review = { ...onMr, account: "home", comments: TWO };
  const out = await toldAfter(reviewMr, review, answering(DRAFTS, { id: 5 }));
  assert.deepEqual(out, [ENGINE]);
  const approved = await toldAfter(
    reviewMr,
    { ...review, approve: true, sha: HEAD },
    answering(DRAFTS, { id: 5 })
  );
  assert.deepEqual(approved, [ENGINE]);
  // Nothing GitLab answers has a number, so no draft is known to be kept.
  const stopped = await toldAfter(reviewMr, review, answering(DRAFTS, {}));
  assert.deepEqual(stopped, [ENGINE]);
});

test("a changed comment is told, and a rebase when it begins and once it is over", async () => {
  const comment = await toldAfter(editComment, COMMENT, answering({}, note));
  assert.deepEqual(comment, [ENGINE]);
  let isRebased = false;
  const moved = { [MR_THERE]: ok({ ...onceThere, sha: headOf(3) }) };
  const rebased = await toldAfter(
    rebaseMr,
    { ...onMr, account: "home", sha: HEAD },
    (sent) => {
      isRebased ||= sent.method === "PUT";
      return answering(isRebased ? moved : {}, {})(sent);
    }
  );
  assert.deepEqual(rebased, [ENGINE, ENGINE]);
});

test("a project named by its number is asked for its path once, however often it changes", async () => {
  const there = world({
    answer: () => ok({ path_with_namespace: "acme/shop" }),
    observers: () => [{ places: [SHOP] }],
    more: serve(changeLive),
  });
  const news = { by: "worker", project: "42" } as const;
  await there.run(call(lookForChanges, { news }));
  await there.run(call(change, { project: "42" }));
  await there.run(call(lookForChanges, { news }));
  assert.equal(askedOf(there, "/projects/42"), 1);
  assert.deepEqual(
    there.raised.map(({ places }) => places),
    [[SHOP], [SHOP]]
  );
});

const place = (index: number) => ({
  host: "gitlab.com",
  scope: `acme/p${index}`,
});
const places = (count: number) =>
  Array.from({ length: count }, (_, index) => place(index));

test("a GitLab that hangs holds up neither the other one nor the next look", async () => {
  const there = world({
    answer: (sent) =>
      sent.account === "home" ? "hangs" : listing([row(1)], sent),
    observers: () => [
      {
        kinds: MRS,
        places: [...places(5), WORK, { ...WORK, scope: "acme/b" }],
      },
    ],
    withClock: true,
  });
  const looked = there.look();
  await there.later(3);
  // The other one is through with both of its projects by now.
  const byAccount = Map.groupBy(there.sent, ({ account }) => account);
  assert.equal(byAccount.get("work")?.length, 2);
  await there.later(20);
  await looked;
  // Of the one that hangs, the other four were not asked for.
  assert.equal(there.sent.length, 3);
});

test("with more than fit in a round each has its turn, and how many wait is written down", async () => {
  const there = world({
    answer: (sent) => listing([], sent),
    observers: () => [{ places: places(25) }],
    withClock: true,
  });
  const round = async () => {
    const before = there.sent.length;
    const looked = there.look();
    await there.later(30);
    await looked;
    return new Set(there.sent.slice(before).map(({ path }) => path));
  };
  const first = await round();
  const second = await round();
  assert.equal(first.size, 40);
  assert.equal(new Set([...first, ...second]).size, 50);
  assert.match(JSON.stringify(there.events), /"lists_left_for_later":10/u);
});

test("a round begins no list after 90 seconds, and the next one goes on with those it left", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => ok([]),
    isRunning: true,
    observers: () => [{ kinds: MRS, places: places(10) }],
    takes: 15,
    withClock: true,
  });
  await there.later(96);
  assert.equal(there.sent.length, 6);
  await there.later(10);
  const asked = there.sent.map(({ path }) => path);
  assert.equal(new Set(asked).size, 7);
  assert.equal(asked.length, 7);
});

test("the next account is asked once the first lost the project, and a long list is read on", async () => {
  let isHomeOut = false;
  const rows = [row(1)];
  const there = world({
    accounts: () => [as("home", "gitlab.com"), as("second", "gitlab.com")],
    answer: (sent) =>
      isHomeOut && sent.account === "home" ? GONE : listing(rows, sent),
    observers: () => [{ kinds: MRS, places: [SHOP] }],
    withClock: true,
  });
  await there.lookAgain();
  assert.deepEqual(
    there.sent.map(({ account }) => account),
    ["home"]
  );
  isHomeOut = true;
  // The second account begins with what is there now.
  await there.lookAgain();
  rows.push(
    ...Array.from({ length: 70 }, (_, index) =>
      row(
        index + 2,
        `2026-12-20T10:09:${String(index % 60).padStart(2, "0")}.000Z`
      )
    ).toSorted((a, b) => (a.updated_at < b.updated_at ? -1 : 1))
  );
  await there.lookAgain();
  assert.equal(new Set(toldOf(there)).size, 70);
});

const Seen = Schema.Struct({
  kind: Schema.Literals(["issue", "pull_request"]),
});
const watched = defineFunction({
  description: "One look of a watch at something that changed since.",
  error: Failure,
  id: "test::watched",
  input: Seen,
  output: Schema.Boolean,
});
const thing = { account: "home", iid: 12, project: "acme/shop" };
const watchedLive = implement(watched, ({ kind }) =>
  Effect.gen(function* lookOnce() {
    if (kind === "issue") {
      yield* lookAtIssue(thing, {
        snapshot: {
          account: "home",
          assigned_to_me: false,
          due: null,
          iid: 12,
          last_comment_id: null,
          project_id: 42,
          state: "open",
        },
        version: "before",
      });
      return true;
    }
    yield* lookAtMr(thing, {
      snapshot: {
        account: "home",
        iid: 12,
        last_comment_id: null,
        merge_status: null,
        pipeline: null,
        project_id: 42,
        standing: "not_yet",
        standing_sha: null,
        state: "open",
      },
      version: "before",
    });
    return true;
  })
);

test.each(["issue", "pull_request"] as const)(
  "a change of an %s that a watch saw is told to pages",
  async (kind) => {
    const there = world({
      answer: ({ path }) => {
        if (path.endsWith("/notes")) {
          return ok([]);
        }
        return path.endsWith("/projects/42")
          ? ok({ path_with_namespace: "acme/shop" })
          : ok(kind === "issue" ? issue : mergeRequest);
      },
      isRunning: true,
      more: serve(watchedLive),
      observers: () => [{ kinds: [kind], places: [WORK] }],
    });
    await there.run(call(watched, { kind }));
    const told = await there.heard;
    assert.equal(told.by, "service");
    assert.deepEqual(told.items, [`${kind}:gitlab.com/acme/shop#12`]);
  }
);

test("an observer hears of its own places and kinds, and of what says neither", () => {
  const event = {
    items: ["pull_request:gitlab.com/acme/shop#12"],
    places: [SHOP],
  };
  const asks = (args: ChangeArgs, other = event) => wants(args, other);
  assert.equal(asks({}), true);
  assert.equal(asks({ places: [{ ...SHOP, scope: "Acme/Shop" }] }), true);
  assert.equal(asks({ places: [WORK] }), false);
  assert.equal(asks({ kinds: ["issue"] }), false);
  const vague = { items: [], places: [] };
  assert.equal(asks({ kinds: ["issue"], places: [WORK] }, vague), true);
});
