// Several Jira sites and accounts for the items' tests, on one worker that lives through a test: what it
// keeps of its reads is kept from one call to the next. The sites answer the JQL this worker writes, and
// refuse all of a query for one project or issue they do not show, as Jira does.
import assert from "node:assert/strict";
import { setImmediate as aTurn } from "node:timers/promises";

import { getAccount, listAccounts, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, ManagedRuntime, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { onTestFinished } from "vitest";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

/** Where every test clock begins. */
export const BEGAN = Date.parse("2026-12-20T10:00:00.000Z");
export const HOME = "home.atlassian.net";
export const WORK = "work.atlassian.net";

type Fields = Readonly<Record<string, Schema.Json>>;
export interface Issue {
  readonly fields: Record<string, Schema.Json>;
  readonly id: string;
  key: string;
}

export const person = (accountId: string, displayName?: string) => ({
  accountId,
  ...(displayName !== undefined && { displayName }),
});
export const ADA = person("ada", "Ada Example");
export const BOB = person("bob", "Bob Example");
const STATUS = {
  done: { id: "30", name: "Shipped", statusCategory: { key: "done" } },
  open: {
    id: "20",
    name: "In Review",
    statusCategory: { key: "indeterminate" },
  },
};

/** A time of these tests: this many minutes after ten. As Jira writes it, in the person's zone. */
export const minute = (after: number, seconds = 0) =>
  new Date(BEGAN + (after * 60 + seconds + 3600) * 1000)
    .toISOString()
    .replace("Z", "+0100");

export const issue = (
  key: string,
  over: Fields = {},
  state: keyof typeof STATUS = "open"
): Issue => ({
  fields: {
    assignee: null,
    created: minute(-60),
    duedate: null,
    issuetype: { name: "Bug" },
    labels: [],
    priority: { id: "2", name: "High" },
    project: {
      id: "10000",
      key: key.split("-")[0] ?? "",
      name: "Shop",
      projectTypeKey: "software",
    },
    reporter: ADA,
    status: STATUS[state],
    summary: `The till of ${key}`,
    updated: minute(-10),
    ...over,
  },
  id: String(10_000 + Number(key.split("-")[1])),
  key,
});

const Search = Schema.Struct({
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
  jql: Schema.String,
  maxResults: Schema.Int,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const Parse = Schema.Struct({ queries: Schema.Array(Schema.String) });
const Bulk = Schema.Struct({ issueIdsOrKeys: Schema.Array(Schema.String) });
export const jqlOf = (sent: Sent) =>
  Schema.decodeUnknownSync(Search)(sent.body).jql;

const refused = (status: number, headers?: Record<string, string>): Answer => ({
  body: { errorMessages: ["words of Jira's nobody may read"] },
  status,
  ...(headers !== undefined && { headers }),
});
export const ok = (body: Schema.Json, status = 200): Answer => ({
  body,
  status,
});

const projectOf = ({ key }: Issue) => key.split("-")[0] ?? "";
const textIn = Schema.decodeUnknownSync(Schema.String);
const timeIn = ({ fields }: Issue, field: "created" | "updated") =>
  Date.parse(textIn(fields[field]));
const personIn = Schema.decodeUnknownOption(
  Schema.Struct({ accountId: Schema.String })
);
const labelsIn = Schema.decodeUnknownSync(Schema.Array(Schema.String));
const quotedIn = (text: string) =>
  [...text.matchAll(/"(?<value>[^"]*)"/gu)].map(([, value = ""]) => value);

type Test = (one: Issue, found: RegExpExecArray, me: string) => boolean;
/** Every clause this worker writes, and which issues it is true of. */
const CLAUSES: readonly (readonly [RegExp, Test])[] = [
  [
    /^(?<field>reporter|assignee) = (?<who>.*)$/u,
    ({ fields }, { groups: { field = "", who = "" } = {} }, me) =>
      Option.getOrUndefined(personIn(fields[field]))?.accountId ===
      (who === "currentUser()" ? me : quotedIn(who)[0]),
  ],
  [
    /^project in /u,
    (one, { input }) => quotedIn(input).includes(projectOf(one)),
  ],
  [/^key in /u, (one, { input }) => quotedIn(input).includes(one.key)],
  [
    /^statusCategory (?<is>!?=) Done$/u,
    ({ fields }, { groups }) =>
      JSON.stringify(fields.status).includes('"done"') === (groups?.is === "="),
  ],
  [
    // To the minute, as Jira compares.
    /^(?<field>created|updated) (?<way><|>=) (?<ms>\d+)$/u,
    (one, { groups: { field, ms, way } = {} }) => {
      const at = timeIn(one, field === "created" ? "created" : "updated");
      const isBefore = Math.floor(at / 60_000) * 60_000 < Number(ms);
      return isBefore === (way === "<");
    },
  ],
  [
    /^labels = /u,
    ({ fields }, { input }) =>
      labelsIn(fields.labels).includes(quotedIn(input)[0] ?? ""),
  ],
  [/^(?:filter =|text ~) /u, () => true],
];

/** Whether an issue fits one clause, or one of several in brackets. */
const fits = (one: Issue, clause: string, me: string): boolean => {
  const inside = /^\((?<inside>.*)\)$/u.exec(clause)?.groups?.inside;
  if (inside !== undefined) {
    return inside
      .replace(/\((?<mine>reporter = .*?\(\) OR .*?\(\))\)/u, "$<mine>")
      .split(" OR ")
      .some((each) => fits(one, each, me));
  }
  for (const [pattern, isTrue] of CLAUSES) {
    const found = pattern.exec(clause);
    if (found !== null) {
      return isTrue(one, found, me);
    }
  }
  return assert.fail(`this Jira knows no clause ${clause}`);
};

export class JiraSite {
  readonly issues: Issue[];
  /** By account: the projects it is not shown. */
  readonly hidden: Readonly<Record<string, readonly string[]>>;
  constructor(
    issues: Issue[],
    hidden: Readonly<Record<string, readonly string[]>> = {}
  ) {
    this.issues = issues;
    this.hidden = hidden;
  }

  shownTo(account: string) {
    return this.issues.filter(
      (one) => !(this.hidden[account] ?? []).includes(projectOf(one))
    );
  }

  /** What stands in a query and is not there for this account. */
  private isUnknown(account: string, jql: string) {
    const shown = this.shownTo(account);
    const projects = new Set(shown.map(projectOf));
    const named = [...jql.matchAll(/project in \((?<list>[^)]*)\)/gu)].flatMap(
      ({ groups }) => quotedIn(groups?.list ?? "")
    );
    const keys = [...jql.matchAll(/key (?:in \(|= )(?<list>[^)]*)/gu)].flatMap(
      ({ groups }) => quotedIn(groups?.list ?? "")
    );
    return (
      named.some((one) => !projects.has(one)) ||
      keys.some((one) => !shown.some(({ key }) => key === one))
    );
  }

  search(account: string, me: string, body: Sent["body"]): Answer {
    const { jql, maxResults, nextPageToken } =
      Schema.decodeUnknownSync(Search)(body);
    if (this.isUnknown(account, jql)) {
      return refused(400);
    }
    const [where = "", order = ""] = jql.split(" ORDER BY ");
    // No clause this worker writes has an AND of its own.
    const all = where.split(" AND ");
    const field = order.startsWith("updated") ? "updated" : "created";
    const way = order.includes("ASC") ? 1 : -1;
    const found = this.shownTo(account)
      .filter((one) => all.every((part) => fits(one, part, me)))
      .toSorted((a, b) => way * (timeIn(a, field) - timeIn(b, field)));
    const start = Number(nextPageToken ?? "0");
    const next = start + maxResults;
    return ok({
      isLast: next >= found.length,
      issues: found.slice(start, next).map(({ fields, id, key }) => ({
        fields,
        id,
        key,
      })),
      ...(next < found.length && { nextPageToken: String(next) }),
    });
  }

  parse(account: string, body: Sent["body"]): Answer {
    const { queries } = Schema.decodeUnknownSync(Parse)(body);
    return ok({
      queries: queries.map((query) => ({
        query,
        ...(this.isUnknown(account, query) && { errors: ["not there"] }),
      })),
    });
  }

  bulk(account: string, body: Sent["body"]): Answer {
    const { issueIdsOrKeys } = Schema.decodeUnknownSync(Bulk)(body);
    return ok({
      issues: this.shownTo(account)
        .filter(
          ({ id, key }) =>
            issueIdsOrKeys.includes(id) || issueIdsOrKeys.includes(key)
        )
        .map(({ id, key }) => ({ id, key })),
    });
  }
}

export interface Reaching {
  readonly hosts: readonly string[];
  readonly status?: "connected" | "needs_sign_in";
  /** Who signed in; ada unless given. */
  readonly me?: string;
}

interface Slow {
  readonly after: number;
  readonly answer: Answer;
}

export interface WorldOptions {
  /** The accounts by name, the default first, each with the sites it reaches. */
  readonly accounts?: Readonly<Record<string, Reaching>>;
  /** In place of the site's own answer; `hangs` for one that never comes, `after` for one that takes seconds. */
  readonly instead?: (
    sent: Sent,
    at: { readonly host: string; readonly rest: string }
  ) => Answer | "hangs" | Slow | undefined;
  /** Served beside the worker's functions. */
  readonly more?: Layer.Layer<never, never, IIIWorker>;
  readonly sites: Readonly<Record<string, JiraSite>>;
  /** What the engine stand-in does besides, such as saying who observes. */
  readonly stands?: Partial<TestLayerOptions>;
}

const accountRow = (
  account: string,
  { me = "ada", status = "connected" }: Reaching,
  isDefault: boolean
) => ({
  account,
  connected_at: "2026-12-08T10:00:00.000Z",
  default: isDefault,
  identity: { id: me, name: `${me}@example.com` },
  labels: [],
  scopes: [],
  service: "atlassian",
  services: ["jira"],
  sign_in_url: `https://engine.example.com/connect/start?account=${account}`,
  status,
});

export const world = ({
  accounts = { home: { hosts: [HOME] } },
  instead,
  more = Layer.empty,
  sites,
  stands = {},
}: WorldOptions) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const over = Promise.withResolvers<Answer>();
  let isOver = false;
  const rows = () =>
    Object.entries(accounts).map(([name, one], index) =>
      accountRow(name, one, index === 0)
    );
  const answerOf = (input: Sent): Answer | "hangs" | Slow => {
    const account = input.account ?? Object.keys(accounts)[0] ?? "";
    const reaching = accounts[account];
    assert.ok(reaching, `no account ${account}`);
    if (input.path === "/oauth/token/accessible-resources") {
      return (
        instead?.(input, { host: "", rest: input.path }) ??
        ok(
          reaching.hosts.map((host) => ({
            id: `cloud-${host}`,
            name: host.split(".")[0] ?? host,
            scopes: ["read:jira-work"],
            url: `https://${host}`,
          }))
        )
      );
    }
    const { host = "", rest = "" } =
      /^\/ex\/jira\/cloud-(?<host>[^/]+)\/rest\/api\/3(?<rest>\/.*)$/u.exec(
        input.path
      )?.groups ?? {};
    const site = sites[host];
    assert.ok(
      site !== undefined && reaching.hosts.includes(host),
      `${account} was asked of ${host}`
    );
    const own = instead?.(input, { host, rest });
    if (own !== undefined) {
      return own;
    }
    const me = reaching.me ?? "ada";
    const answers = new Map<string, () => Answer>(
      Object.entries({
        "/filter/my": () => ok([{ id: "77", name: "Tills" }]),
        "/issue/bulkfetch": () => site.bulk(account, input.body),
        "/jql/parse": () => site.parse(account, input.body),
        "/search/jql": () => site.search(account, me, input.body),
      })
    );
    return answers.get(rest)?.() ?? refused(404);
  };
  const connect = serve(
    implement(request, (given) =>
      Effect.suspend(() => {
        const input = asSent(given);
        sent.push(input);
        const said = (one: Answer) => ({
          account: input.account ?? "home",
          labels: [],
          redirect: null,
          ...one,
        });
        const answer = answerOf(input);
        if (answer !== "hangs" && "after" in answer) {
          return Effect.succeed(said(answer.answer)).pipe(
            Effect.delay(`${isOver ? 0 : answer.after} seconds`)
          );
        }
        return answer === "hangs"
          ? Effect.promise(async () => said(await over.promise))
          : Effect.succeed(said(answer));
      })
    ),
    implement(listAccounts, () => Effect.sync(() => ({ accounts: rows() }))),
    implement(getAccount, ({ account }) =>
      Effect.sync(() => {
        const [first, ...others] = rows();
        assert.ok(first);
        return {
          ...(others.find((one) => one.account === account) ?? first),
          account_id: "00000000-0000-4000-8000-000000000001",
          display_name: "ada@example.com",
          named: false,
        };
      })
    )
  );
  const worker = Layer.merge(functions, more).pipe(
    Layer.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({}))),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        onEvent: (one) => {
          events.push(one);
        },
        ...stands,
      })
    )
  );
  const clock = Layer.effectDiscard(TestClock.setTime(BEGAN)).pipe(
    Layer.provideMerge(TestClock.layer())
  );
  const runtime = ManagedRuntime.make(worker.pipe(Layer.provideMerge(clock)));
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  /** Moves the clock on, a second at a time so that what waits for one thing can go on to the next. */
  const later = async (seconds: number): Promise<void> => {
    await run(TestClock.adjust("1 second"));
    await aTurn();
    if (seconds > 1) {
      await later(seconds - 1);
    }
  };
  onTestFinished(async () => {
    isOver = true;
    over.resolve({ body: {}, status: 504 });
    const standing = await runtime.runPromise(
      TestClock.testClockWith(Effect.succeed)
    );
    let isGone = false;
    const gone = runtime.dispose().finally(() => {
      isGone = true;
    });
    // On a clock that stands, a shutdown waits for what is still under way.
    const move = async (): Promise<void> => {
      if (!isGone) {
        await Effect.runPromise(standing.adjust("1 second"));
        await aTurn();
        await move();
      }
    };
    await Promise.all([gone, move()]);
  });
  return {
    events,
    later,
    run,
    sent,
    /** What Jira was asked since the last time, the sites an account reaches left out. */
    take: () =>
      sent
        .splice(0)
        .filter(({ path }) => path !== "/oauth/token/accessible-resources"),
  };
};
