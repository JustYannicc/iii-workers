// What the page says before an account is made active, against what happens: every pair of copies a
// sign-in or a key can keep, whatever the chosen account has on or waits for, through the real
// handlers, doing afterwards only what was said and what the account's row offers.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { test } from "vitest";

import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { registerDeclared } from "../src/declared.ts";
import { deliverPageLive } from "../src/deliver-page.ts";
import { listAccountsLive, setDefaultAccountLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { lostBySwitch } from "../ui/src/declared.ts";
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
type Kind = (typeof KINDS)[number];
const TAKES = ["sign_in", "key"] as const;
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
const SECRETS = {
  Alpha: "ALPHA_COPY",
  Beta: "BETA_COPY",
  Gamma: "GAMMA_COPY",
} as const;

const serviceOf = (takes: (typeof TAKES)[number], name: Name) =>
  takes === "sign_in"
    ? { ...slack, id: IDS[name], name, suite }
    : ({
        api: { base_url: provider.service.api.base_url },
        auth: { in: "header", name: "x-api-key", type: "api_key" },
        connecting: { key_from: { url: "https://example.com/keys" } },
        id: IDS[name],
        name,
        suite,
      } satisfies Service);

const entryOf = (description: Service, name: Name, kind: Kind) => ({
  description,
  owner: "slack",
  ...(kind === "store_as" && {
    store_as: { readers: ["slack"], secret: SECRETS[name] },
  }),
  ...(kind === "on_allow" && {
    deliver_on_allow: { reader: "slack", secret: SECRETS[name] },
  }),
});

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

/** The person's Allow of one service for one account. */
const allows = (service: string, account: string) =>
  Effect.gen(function* allowsOne() {
    const page = yield* deliverPageLive.handler({
      headers: { "tailscale-user-login": "op@example.com" },
      query_params: { account, service },
    });
    const offer = /offer=(?<token>[\w-]{32})/u.exec(page.body)?.groups?.token;
    assert.ok(offer !== undefined, page.body);
    assert.equal((yield* answer(offer)).status_code, 200);
  });

/** Every Review the account's row shows, one after the other. */
const allowsAll = (account: string) =>
  Effect.gen(function* allowsEach() {
    for (const _name of NAMES) {
      const { review } = accountIn(yield* shown, account);
      if (review?.url !== undefined) {
        const service = new URL(review.url).searchParams.get("service");
        yield* allows(service ?? "", account);
      }
    }
    assert.equal(accountIn(yield* shown, account).review, undefined);
  });

/** The copies kept now, by service, with the account each holds. */
const kept = copies.list.pipe(
  Effect.map(
    (all) =>
      new Map(
        NAMES.flatMap((name) => {
          const copy = all.find(({ service }) => service === IDS[name]);
          return copy?.account === undefined ? [] : [[name, copy.account]];
        })
      )
  )
);

const namesIn = (said: string | undefined): readonly Copied[] =>
  NAMES.filter((name) => said?.includes(name) === true);

const STATES = TAKES.flatMap((takes) =>
  KINDS.flatMap((alpha) =>
    KINDS.flatMap((beta) =>
      ON.flatMap((on) =>
        WAITS.map((waits) => ({ alpha, beta, on, takes, waits }))
      )
    )
  )
).filter(({ alpha, beta }) => alpha !== "none" || beta !== "none");

test.each(STATES)(
  "$takes: Alpha $alpha, Beta $beta, the chosen account has $on on and waits for $waits",
  async ({ alpha, beta, on, takes, waits }) => {
    const kinds = { Alpha: alpha, Beta: beta, Gamma: "none" as const };
    const services = {
      Alpha: serviceOf(takes, "Alpha"),
      Beta: serviceOf(takes, "Beta"),
      Gamma: serviceOf(takes, "Gamma"),
    };
    const { made, run } = world();

    /** Signs the account in for one service; a key goes to every service at once. */
    const connects = (account: string | undefined, name: Name) =>
      Effect.gen(function* connectsOne() {
        const service = services[name];
        if ("type" in service.auth && service.auth.type === "oauth2") {
          provider.person = {
            email: `${account}@example.com`,
            id: `${account}`,
          };
          yield* signInOnPage(account ?? "", {
            ...slack,
            id: IDS[name],
            name,
            suite,
          });
        } else {
          yield* linkNewKeyLive.handler({
            ...(account !== undefined && { account }),
            key: `key-${account ?? "new"}-${made.secrets.size}`,
            service: IDS.Alpha,
          });
        }
        yield* syncDeclared();
      });
    const added = (name: string) =>
      Effect.gen(function* adds() {
        if (takes === "sign_in") {
          for (const each of name === "home"
            ? ALL
            : [...on, "Gamma" as const]) {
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
        const home = yield* added("home");
        yield* allowsAll(home);
        const work = yield* added("work");
        made.changeAccount("slack", work, (stored): AccountRecord => {
          const { begun_on_page: mark, ...rest } = {
            ...stored,
            on: Object.fromEntries(
              Object.entries(stored.on ?? {}).filter(
                ([id]) =>
                  id === IDS.Gamma || on.some((name) => IDS[name] === id)
              )
            ),
          };
          return {
            ...rest,
            ...(mark !== undefined &&
              waits !== "first sign-in here" && { begun_on_page: mark }),
            ...(waits === "reconnect" && { status: "needs_sign_in" as const }),
          };
        });
        const row = yield* shown;
        const before = yield* kept;
        assert.deepEqual(
          [...before.keys()],
          NAMES.filter((name) => kinds[name] !== "none")
        );
        assert.equal(suiteLook(row).status, "connected");

        const said = lostBySwitch(row, accountIn(row, work)) ?? "";
        const [ends = "", taken = ""] = [
          /^.*Switching back needs a new Allow[^.]*\./u.exec(said)?.[0],
          /(?:Once this account|This server) .*$/u.exec(said)?.[0],
        ];
        assert.equal([ends, taken].filter(Boolean).join(" "), said);

        /** The badge never says Connected while the server has nothing of the chosen account. */
        const honest = Effect.gen(function* honest() {
          const now = yield* shown;
          const inUse = [...(yield* kept).values()].includes(work);
          if (!inUse) {
            assert.notEqual(suiteLook(now).status, "connected");
            assert.ok(needsAttention(now));
          }
          return now;
        });
        /** Whether what is said to be taken away later is there still. */
        const takenIs = (there: boolean) =>
          Effect.gen(function* checksTaken() {
            const now = yield* kept;
            for (const name of namesIn(taken)) {
              assert.equal(now.has(name), there, `${name}: ${said}`);
            }
          });

        yield* setDefaultAccountLive.handler({
          account: work,
          service: "slack",
        });
        const after = yield* kept;
        // What ends at once is exactly what was said to, and what the first words of the other say.
        assert.deepEqual(
          [...before.keys()].filter((name) => !after.has(name)),
          NAMES.filter(
            (name) =>
              namesIn(ends).includes(name) ||
              (taken.startsWith("This") && namesIn(taken).includes(name))
          ),
          said
        );
        yield* honest;

        // Then what was said to do, each only as the row offers it.
        const reconnects =
          waits !== "nothing" &&
          (takes === "key" ? /paste/u : /reconnect/u).test(said);
        if (reconnects) {
          yield* takenIs(true);
          const now = yield* shown;
          const chosen = accountIn(now, work);
          const { byKey, onRow, replaceKey } = reconnectPlace(now, chosen);
          assert.equal(takes === "key" ? byKey || replaceKey : onRow, true);
          const at = ALL.find(
            (name) => IDS[name] === chosen.again?.input.service
          );
          assert.ok(at !== undefined);
          yield* connects(work, at);
          yield* honest;
          yield* takenIs(!taken.startsWith("Once this account is reconnected"));
        }
        for (const name of namesIn(ends)) {
          const now = yield* shown;
          const chosen = accountIn(now, work);
          if (chosen.services?.includes(IDS[name]) !== true) {
            assert.match(
              ends,
              takes === "key" ? /paste/u : /turn (?:it|them) on/u
            );
            if (takes === "key") {
              assert.equal(reconnectPlace(now, chosen).replaceKey, true, said);
            } else {
              assert.ok(chosen.turnOn.some((each) => each.name === name));
            }
            yield* connects(work, name);
            yield* honest;
          }
        }
        yield* takenIs(taken.startsWith("Once this account is allowed"));
        yield* allowsAll(work);
        yield* honest;
        yield* takenIs(false);

        // Nothing else is missing; what is, comes back as said.
        const now = yield* kept;
        assert.deepEqual(
          [...before.keys()].filter((name) => !now.has(name)),
          namesIn(taken),
          said
        );
        for (const name of namesIn(taken)) {
          yield* connects(work, name);
        }
        // A new key needs a new Allow, which the row asks for.
        yield* allowsAll(work);
        const last = yield* kept;
        if ([...last.values()].includes(work)) {
          assert.deepEqual(
            [...last],
            [...before.keys()].map((name) => [name, work])
          );
          assert.equal(suiteLook(yield* shown).status, "connected");
        }
      }).pipe(
        under(
          readOf(
            ...ALL.map((name) => entryOf(services[name], name, kinds[name]))
          )
        )
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);
