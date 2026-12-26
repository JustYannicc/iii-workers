// What a worker owes an account is done while the account is still there, once the person has agreed
// to its removal: asked by the name it has now, outside the locks a removal holds, and never in the
// way of the removal. The workers are stand-ins; the accounts and their removal are connect's.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { Duration } from "effect";
import { implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { AccountRecord } from "../src/accounts.ts";
import { checksFinished } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { accountRemovalCostsLive } from "../src/removal-asked.ts";
import { beforeRemoval, removalCosts } from "../src/removal-costs.ts";
import { Patience } from "../src/removal-first.ts";
import { sayingOf } from "../src/said.ts";
import { whyNotWords } from "../src/service-choice.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { connect, makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const kind = {
  id: "conversations",
  one: "1 conversation goes back now.",
  several: "{count} conversations go back now.",
  undone: {
    one: "1 conversation stays away.",
    several: "{count} conversations stay away.",
  },
};
const mail: Service = {
  ...provider.service,
  suite: { id: "office", name: "Office" },
  removal_costs: [
    { id: "mails", one: "1 mail goes.", several: "{count} mails go." },
    kind,
  ],
};
type Counts = Readonly<Record<string, number>>;
type First = Effect.Effect<Counts, unknown, Layer.Success<World["layer"]>>;

const WORK = { account: "work", service: mail.id };

const accounts = listAccountsLive
  .handler({})
  .pipe(Effect.map((listed) => listed.accounts.map(({ account }) => account)));

/** Removes the account "work", its worker doing this first, and tells what came of it. */
const removing = async (
  first: First | ((w: World) => First),
  then: (record: AccountRecord) => AccountRecord = (record) => record,
  patience?: Duration.Input,
  title?: string
) => {
  const asked: { readonly account: string; readonly there: boolean }[] = [];
  let rereads = 0;
  const w = makeWorld({}, ({ functionId }, proceed) => {
    rereads += functionId === checksFinished.id ? 1 : 0;
    return proceed;
  });
  const { close, run } = open(w);
  onTestFinished(close);
  const worker = serve(
    implement(removalCosts("mail"), () =>
      Effect.succeed({ counts: { conversations: 2, mails: 1 } })
    ),
    implement(beforeRemoval("mail"), ({ account }) =>
      Effect.gen(function* doing() {
        const there = yield* accounts;
        asked.push({ account, there: there.includes(account) });
        return { counts: yield* Effect.isEffect(first) ? first : first(w) };
      }).pipe(Effect.orDie)
    )
  );
  const exit = await run(
    Effect.gen(function* agreed() {
      yield* connect(provider, "work", mail);
      w.changeAccount("office", "work", then);
      if (title !== undefined) {
        yield* renameAccountLive.handler({ ...WORK, to: title });
      }
      const { says } = yield* accountRemovalCostsLive.handler(WORK);
      const removed = yield* Effect.result(
        removeAccountLive.handler({ ...WORK, account: title ?? WORK.account })
      );
      const { accounts: rows } = yield* listAccountsLive.handler({});
      return { left: yield* accounts, removed, rows, says };
    }).pipe(
      Effect.provide(Layer.fresh(worker)),
      Effect.provideService(PinnedOwners, { [mail.id]: "mail" }),
      Effect.provideService(Patience, patience ?? "15 seconds")
    )
  );
  assert.ok(exit._tag === "Success", String(exit));
  return { ...exit.value, asked, rereads };
};

test("the worker is asked while the account is there, and a removal with nothing left undone says nothing of it", async () => {
  const { asked, left, removed, rereads, says } = await removing(
    Effect.succeed({ conversations: 0 })
  );
  // Every open page is told as it begins; that the account is gone has an event of its own.
  assert.equal(rereads, 1);
  assert.deepEqual(says, ["1 mail goes.", "2 conversations go back now."]);
  assert.deepEqual(asked, [{ account: "work", there: true }]);
  assert.ok(removed._tag === "Success");
  assert.deepEqual(removed.success, { account: "work", service: "office" });
  assert.deepEqual(left, []);
});

test("what was not done is said, and what nobody knows of is no silence; the account goes all the same", async () => {
  const some = await removing(Effect.succeed({ conversations: 1 }));
  const failed = await removing(Effect.die(new Error("state is away")));
  const silent = await removing(Effect.succeed({}));
  assert.deepEqual(
    [some, failed, silent].map(({ left, removed }) => ({
      left,
      undone: removed._tag === "Success" ? removed.success.undone : removed,
    })),
    [
      {
        left: [],
        undone: { complete: true, says: ["1 conversation stays away."] },
      },
      { left: [], undone: { complete: false, says: [] } },
      { left: [], undone: { complete: false, says: [] } },
    ]
  );
});

test("an account that cannot be asked any more is not, and what stays undone is said before and after", async () => {
  const signedOut = await removing(Effect.die("not asked"), (record) => ({
    ...record,
    status: "needs_sign_in",
  }));
  const off = await removing(Effect.die("not asked"), (record) => ({
    ...record,
    on: {},
  }));
  for (const { asked, left, removed, says } of [signedOut, off]) {
    assert.deepEqual(says, ["1 mail goes.", "2 conversations stay away."]);
    assert.deepEqual(asked, []);
    assert.ok(removed._tag === "Success");
    // The dialog may have been opened before that, and have promised something else.
    assert.deepEqual(removed.success.undone, {
      complete: true,
      says: ["2 conversations stay away."],
    });
    assert.deepEqual(left, []);
  }
});

test("a worker that never answers holds the removal up for a while only", async () => {
  const { left, removed } = await removing(
    Effect.never,
    undefined,
    "50 millis"
  );
  assert.ok(removed._tag === "Success");
  assert.deepEqual(removed.success.undone, { complete: false, says: [] });
  assert.deepEqual(left, []);
});

test("while it goes on every list says so, and the account is neither removed twice nor renamed", async () => {
  const seen: unknown[] = [];
  const { left, removed } = await removing(
    Effect.gen(function* meanwhile() {
      const { accounts: listed } = yield* listAccountsLive.handler({});
      seen.push(
        listed.map((row) => "removing" in row && row.removing),
        (yield* Effect.flip(removeAccountLive.handler(WORK)))._tag,
        (yield* Effect.flip(
          renameAccountLive.handler({ ...WORK, to: "office" })
        ))._tag
      );
      return { conversations: 0 };
    })
  );
  assert.deepEqual(seen, [[true], "ServiceUnavailable", "ServiceUnavailable"]);
  assert.ok(removed._tag === "Success");
  assert.deepEqual(left, []);
});

test("an account removed by the name it was given goes, also when that name was changed as the removal began", async () => {
  const { asked, left, removed } = await removing(
    (w) =>
      Effect.sync(() => {
        w.changeAccount("office", "work", (record) => ({
          ...record,
          title: "later",
        }));
        return { conversations: 0 };
      }),
    undefined,
    undefined,
    "mine"
  );
  assert.deepEqual(asked, [{ account: "work", there: true }]);
  assert.ok(removed._tag === "Success", String(removed));
  assert.deepEqual(removed.success, { account: "work", service: "office" });
  assert.deepEqual(left, []);
});

test("another account that got the name meanwhile is not removed in its place, and nothing says it is going", async () => {
  const { left, removed, rereads, rows } = await removing((w) =>
    Effect.sync(() => {
      w.changeAccount("office", "work", (record) => ({
        ...record,
        account_id: "00000000-0000-4000-8000-00000000ffff",
        connected_at: "2026-12-01T00:00:00.000Z",
      }));
      return { conversations: 0 };
    })
  );
  assert.ok(removed._tag === "Failure");
  assert.equal(removed.failure._tag, "AccountNotFound");
  assert.deepEqual(left, ["work"]);
  // Told once more now that it came to nothing: a page that showed it as going looks again.
  assert.equal(rereads, 2);
  assert.deepEqual(
    rows.map((row) => "removing" in row),
    [false]
  );
});

test("the words for what was left undone are held to the same rule as the others", () => {
  const having = (several: string) =>
    whyNotWords({
      ...mail,
      removal_costs: [{ ...kind, undone: { ...kind.undone, several } }],
    });
  assert.equal(whyNotWords(mail), undefined);
  for (const bad of [
    "Some stay away.",
    "{count} stay, see mail.example.com.",
  ]) {
    const why = having(bad);
    assert.equal(
      why === undefined ? undefined : sayingOf(why).id,
      "services.removal-costs",
      bad
    );
  }
});
