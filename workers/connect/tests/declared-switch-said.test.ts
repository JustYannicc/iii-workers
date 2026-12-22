// What the page says before an account is made active, against what happens: every pair of copies a
// sign-in or a key can keep, whatever the chosen account has on or waits for, through the real
// handlers. Afterwards it does what the account's row offers, in the order that was said and in the
// other one, or removes the account before it, or switches back: nothing stops that was not said to.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { test } from "vitest";

import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { registerDeclared } from "../src/declared.ts";
import { deliverPageLive } from "../src/deliver-page.ts";
import {
  listAccountsLive,
  removeAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { declaredAccountLine, lostBySwitch } from "../ui/src/declared.ts";
import { needsAttention, reconnectPlace, suiteLook } from "../ui/src/look.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { AccountRow, SuiteRow } from "../ui/src/suites.ts";
import {
  answer,
  readOf,
  reviewFixture,
  under,
  world,
} from "./declared-review-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { operatorApp, signInOnPage, slack } = reviewFixture(provider);

const KINDS = ["none", "store_as", "on_allow"] as const;
type Kind = (typeof KINDS)[number] | "own" | "unreadable";
/** One sign-in whose services ask for the same scopes, one where each asks for its own, a key. */
const TAKES = ["sign_in", "sign_in by scope", "key"] as const;
type Takes = (typeof TAKES)[number];
const WAITS = ["nothing", "first sign-in here", "reconnect"] as const;
const suite = { id: "slack", name: "Slack" };
const IDS = {
  Alpha: "slack",
  Beta: "slack-beta",
  Gamma: "slack-gamma",
} as const;
type Name = keyof typeof IDS;
/** The two whose copies vary. Gamma keeps none, and every account has it on. */
const NAMES = ["Alpha", "Beta"] as const;
const ALL = [...NAMES, "Gamma"] as const;
type Copied = (typeof NAMES)[number];
/** What the chosen account may have on. */
const ON: readonly (readonly Copied[])[] = [[], ["Alpha"], ["Beta"], NAMES];

const oauthOf = (name: Name, scoped: boolean) => ({
  ...slack,
  auth: scoped
    ? { ...slack.auth, scopes: [`${name.toLowerCase()}:read`] }
    : slack.auth,
  id: IDS[name],
  name,
  suite,
});
const keyOf = (name: Name): Service => ({
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://example.com/keys" } },
  id: IDS[name],
  name,
  suite,
});

const secretOf = (name: Name, kind: Kind) =>
  `${name.toUpperCase()}${kind === "own" ? "_{ACCOUNT}" : ""}_COPY`;
const entryOf = (description: Service, name: Name, kind: Kind) => {
  const secret = secretOf(name, kind);
  return {
    description,
    owner: "slack",
    ...((kind === "store_as" || kind === "unreadable") && {
      store_as: { readers: ["slack"], secret },
    }),
    ...((kind === "on_allow" || kind === "own") && {
      deliver_on_allow: { reader: "slack", secret },
    }),
  };
};

const shown = Effect.gen(function* shown() {
  const { services } = yield* listServicesLive.handler({});
  const { accounts } = yield* listAccountsLive.handler({});
  const [row] = suitesOf(services, accounts, []);
  assert.ok(row !== undefined);
  return row;
});

const accountIn = (row: SuiteRow, name: string): AccountRow => {
  const found = row.accounts.find((each) => each.account === name);
  assert.ok(found !== undefined, name);
  return found;
};

/** Every Review the account's row shows, one after the other, each once: how many there were. */
const allowsAll = (account: string) =>
  Effect.gen(function* allowsEach() {
    let count = 0;
    for (const _name of ALL) {
      const { review } = accountIn(yield* shown, account);
      if (review?.url !== undefined) {
        const service = new URL(review.url).searchParams.get("service") ?? "";
        const page = yield* deliverPageLive.handler({
          headers: { "tailscale-user-login": "op@example.com" },
          query_params: { account, service },
        });
        const offer = /offer=(?<token>[\w-]{32})/u.exec(page.body)?.groups
          ?.token;
        assert.ok(offer !== undefined, page.body);
        assert.equal((yield* answer(offer)).status_code, 200);
        count += 1;
      }
    }
    assert.equal(accountIn(yield* shown, account).review, undefined);
    return count;
  });

/** The copies kept now, each as its service and the account it holds. */
const kept = copies.list.pipe(
  Effect.map((all) =>
    NAMES.flatMap((name) =>
      all.flatMap(({ account, service }) =>
        service === IDS[name] && account !== undefined
          ? [`${name} of ${account}`]
          : []
      )
    )
  )
);

const chooses = (account: string) =>
  setDefaultAccountLive.handler({ account, service: "slack" });

const namesIn = (said: string | undefined): readonly Copied[] =>
  NAMES.filter((name) => said?.includes(name) === true);

/** What was said, taken apart: every sentence is one of these. */
const readSaid = (said: string) => {
  const rest = new Set(said === "" ? [] : said.split(/(?<=\.) /u));
  const take = (pattern: RegExp): string => {
    const found = [...rest].filter((each) => pattern.test(each));
    for (const each of found) {
      rest.delete(each);
    }
    return found.join(" ");
  };
  const allow = take(/ at once, until you review and allow /u);
  const now = take(/ working on this server at once\.$/u);
  const later = take(
    /, unless (?:it is|they are) turned on for this account by then\.$/u
  );
  const unsigned = take(/, unless this account is signed in here by then\.$/u);
  const off = take(/^(?:It isn't|They aren't) turned on for this account/u);
  const first = take(/^Sign in, turn services on or paste a key before /u);
  const back = take(/^Switching back needs a new Allow/u);
  const expired = take(/^The account that is active now needs a sign-in/u);
  assert.deepEqual([...rest], [], said);
  assert.equal(now !== "", off !== "", said);
  return {
    back: back !== "",
    expired: expired !== "",
    first: first !== "",
    later: namesIn(later),
    unsigned: namesIn(unsigned),
    now: NAMES.filter((name) => namesIn(`${allow} ${now}`).includes(name)),
  };
};

/** What the person does after the switch. */
const NEXT = ["sign in, then allow", "allow first", "remove", "back"] as const;

interface State {
  readonly alpha: Kind;
  readonly beta: Kind;
  readonly on: readonly Copied[];
  readonly takes: Takes;
  readonly next: (typeof NEXT)[number];
  readonly waits: (typeof WAITS)[number];
}

const statesOf = (
  alphas: readonly Kind[],
  betas: readonly Kind[]
): readonly State[] =>
  TAKES.flatMap((takes) =>
    alphas.flatMap((alpha) =>
      betas.flatMap((beta) =>
        ON.flatMap((on) =>
          [
            ...WAITS.map((waits) => ({ next: NEXT[0], waits })),
            ...NEXT.slice(1).map((next) => ({ next, waits: WAITS[0] })),
          ].map((each) => ({ alpha, beta, on, takes, ...each }))
        )
      )
    )
  );

const STATES = [
  ...statesOf(KINDS, KINDS).filter(
    ({ alpha, beta }) => alpha !== "none" || beta !== "none"
  ),
  // A copy per account beside one that follows the default, and a name connect may not read.
  ...statesOf(["on_allow", "store_as"], ["own"]),
  ...statesOf(["unreadable"], ["on_allow", "store_as"]),
];

test.each(STATES)(
  "$takes: Alpha $alpha, Beta $beta, the chosen account has $on on and waits for $waits; $next",
  async ({ alpha, beta, on, takes, next, waits }) => {
    const kinds = { Alpha: alpha, Beta: beta, Gamma: "none" as const };
    const byKey = takes === "key";
    const oauth = (name: Name) => oauthOf(name, takes === "sign_in by scope");
    const { made, run } = world();
    const follows = NAMES.filter(
      (name) => kinds[name] === "store_as" || kinds[name] === "on_allow"
    );

    /** Signs the account in for one service; a key goes to every service at once. */
    const connects = (account: string | undefined, name: Name) =>
      Effect.gen(function* connectsOne() {
        if (byKey) {
          yield* linkNewKeyLive.handler({
            ...(account !== undefined && { account }),
            key: `key-${account ?? "new"}-${made.secrets.size}`,
            service: IDS.Alpha,
          });
        } else {
          provider.person = {
            email: `${account}@example.com`,
            id: `${account}`,
          };
          yield* signInOnPage(account ?? "", oauth(name));
        }
        yield* syncDeclared();
      });
    const added = (name: string, services: readonly Name[]) =>
      Effect.gen(function* adds() {
        if (!byKey) {
          for (const each of services) {
            yield* connects(name, each);
          }
          return name;
        }
        const before = new Set(
          (yield* shown).accounts.map(({ account }) => account)
        );
        yield* connects(undefined, "Alpha");
        const label = (yield* shown).accounts.find(
          ({ account }) => !before.has(account)
        )?.account;
        assert.ok(label !== undefined);
        return label;
      });

    const exit = await run(
      Effect.gen(function* switches() {
        yield* operatorApp;
        yield* registerDeclared;
        const home = yield* added("home", ALL);
        yield* allowsAll(home);
        const work = yield* added("work", [...on, "Gamma"]);
        // What the account has on is set before its own copy is allowed, what it waits for after.
        made.changeAccount("slack", work, (stored): AccountRecord => ({
          ...stored,
          on: Object.fromEntries(
            Object.entries(stored.on ?? {}).filter(
              ([id]) => id === IDS.Gamma || on.some((name) => IDS[name] === id)
            )
          ),
        }));
        yield* syncDeclared();
        yield* allowsAll(work);
        made.changeAccount("slack", work, (stored): AccountRecord => {
          const { begun_on_page: mark, ...rest } = stored;
          return {
            ...rest,
            ...(mark !== undefined &&
              waits !== "first sign-in here" && { begun_on_page: mark }),
            ...(waits === "reconnect" && { status: "needs_sign_in" as const }),
          };
        });
        // As the check after a sign-in elsewhere: a copy it may no longer write is taken back.
        yield* syncDeclared();
        if (alpha === "unreadable") {
          yield* copies.remove(IDS.Alpha);
          made.forbidden.add(secretOf("Alpha", alpha));
        }
        const row = yield* shown;
        const before = yield* kept;
        const lostFrom = (now: readonly string[]) =>
          follows.filter(
            (name) =>
              before.includes(`${name} of ${home}`) &&
              !now.some((each) => each.startsWith(`${name} of `))
          );
        assert.deepEqual(lostFrom(before), []);

        const text = lostBySwitch(row, accountIn(row, work)) ?? "";
        const said = readSaid(text);
        assert.equal(
          said.back,
          said.now.some((name) => kinds[name] === "on_allow"),
          text
        );

        const allows = follows.some((name) => kinds[name] === "on_allow");
        const ownBeta = `Beta of ${work}`;
        /** Nothing is gone that was not said to go, now or once another has switched. */
        const nothingUnsaid = Effect.gen(function* nothingUnsaid() {
          const now = yield* kept;
          const gone = lostFrom(now);
          assert.ok(
            gone.every((name) => [...said.now, ...said.later].includes(name)),
            `${gone.join(",")}: ${text}`
          );
          // An Allow already given ends only where that was said, when the switch loses anything.
          if (text !== "" && beta === "own" && before.includes(ownBeta)) {
            assert.ok(now.includes(ownBeta) || said.first, text);
          }
          return now;
        });
        /** The badge never says Connected while the server has nothing of the chosen account. */
        const honest = Effect.gen(function* honest() {
          const now = yield* shown;
          const copied = yield* nothingUnsaid;
          const left = copied.includes(ownBeta);
          if (
            !left &&
            !follows.some((name) => copied.includes(`${name} of ${work}`))
          ) {
            assert.notEqual(suiteLook(now).status, "connected", text);
            assert.ok(needsAttention(now), text);
            assert.ok(
              accountIn(now, work).needsPerson ||
                declaredAccountLine(now, accountIn(now, work)) !== undefined,
              text
            );
          }
          return now;
        });
        const names = follows.filter((name) =>
          before.includes(`${name} of ${home}`)
        );
        yield* chooses(work);
        // A copy that stays with the account before is said to, since connect renews it no more.
        const stay = yield* kept;
        assert.deepEqual(
          names.filter((name) => !byKey && stay.includes(`${name} of ${home}`)),
          NAMES.filter(
            (name) => [...said.later, ...said.unsigned].includes(name) && !byKey
          ),
          text
        );
        // What ends at once is exactly what was said to.
        assert.deepEqual(lostFrom(yield* kept), said.now, text);
        yield* honest;

        /** What the row offers that signs in: Reconnect, Turn on, or one paste. */
        const signsIn = Effect.gen(function* signsInAll() {
          const now = yield* shown;
          const chosen = accountIn(now, work);
          const place = reconnectPlace(now, chosen);
          if (byKey) {
            const missing = follows.some(
              (name) => chosen.services?.includes(IDS[name]) !== true
            );
            if (place.byKey || (missing && place.replaceKey)) {
              yield* connects(work, "Alpha");
            }
          } else if (place.onRow) {
            const at = ALL.find(
              (name) => IDS[name] === chosen.again?.input.service
            );
            assert.ok(at !== undefined);
            yield* connects(work, at);
          }
          yield* honest;
          // What was to stop later has, as soon as another copy is the account's.
          if (!byKey) {
            const copied = yield* kept;
            const moved = follows.some((name) =>
              copied.includes(`${name} of ${work}`)
            );
            for (const name of said.later) {
              assert.equal(lostFrom(copied).includes(name), moved, text);
            }
          }
          for (const { name } of accountIn(yield* shown, work).turnOn) {
            const at = follows.find((each) => each === name);
            if (at !== undefined && kinds[at] !== "unreadable") {
              yield* connects(work, at);
              yield* honest;
            }
          }
        });

        if (next === "remove") {
          yield* removeAccountLive.handler({ account: home, service: "slack" });
          const now = yield* shown;
          const copied = yield* kept;
          if (!copied.some((each) => each.endsWith(` of ${work}`))) {
            assert.notEqual(suiteLook(now).status, "connected", text);
            assert.ok(needsAttention(now), text);
          }
          return;
        }
        if (next === "back") {
          yield* chooses(home);
          yield* syncDeclared();
          const now = yield* kept;
          for (const name of said.now) {
            assert.equal(
              now.includes(`${name} of ${home}`),
              kinds[name] !== "on_allow",
              text
            );
          }
          yield* allowsAll(home);
          assert.deepEqual(lostFrom(yield* kept), [], text);
          return;
        }
        if (next === "allow first") {
          yield* allowsAll(work);
          yield* honest;
        }
        yield* signsIn;
        const again = yield* allowsAll(work);
        if (next === "allow first" && !allows && beta !== "own") {
          assert.equal(again, 0, text);
        }
        yield* honest;

        // Whatever the row could do is done: every copy is the account's, but for a key's row
        // whose own name connect may not read, which offers nothing.
        const after = yield* kept;
        const stuck = byKey && alpha === "unreadable";
        for (const name of follows) {
          if (!stuck || on.includes(name)) {
            assert.ok(
              after.includes(`${name} of ${work}`) ||
                (stuck && waits !== "nothing"),
              `${name}: ${text}`
            );
          }
        }
      }).pipe(
        under(
          readOf(
            ...ALL.map((name) =>
              entryOf(byKey ? keyOf(name) : oauth(name), name, kinds[name])
            )
          )
        )
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);
