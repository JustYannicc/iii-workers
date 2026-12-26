// A restart of connect, or of the engine, while the person is at the provider's page: their answer
// still finishes the sign-in, once. A restart here is the same world opened again: its state and its
// token store stay, everything connect held in memory is gone.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Clock, Effect, Exit, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve } from "iii-effect";
import { memoryState, stateSet, stateSwap, stateTake } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  deleteAccount,
  findAccount,
  onOf,
  services,
  updateAccount,
} from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import { consolesFrom } from "../src/consoles.ts";
import { attemptEnded } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { renameAccountLive } from "../src/functions.ts";
import { KEY_NAME } from "../src/kept-sign-ins.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { callbackPageLive } from "../src/routes.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { landed, posted } from "./attempt-checks.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-1" };

const CONSOLE = "https://console.example.com";
const { consoles } = consolesFrom(CONSOLE);

const part = (id: string, suite: string): OAuthService => ({
  ...provider.service,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: [id],
  },
  id,
  name: id,
  suite: { id: suite, name: suite },
});
const mail = part("mail", "google");
const sleep = part("sleep", "google-health");

/** No page is open to ask how a sign-in ended. */
const noPage = serve(implement(attemptEnded, Effect.succeed));

/** Runs `what` in the world as connect started anew, `later` after now, and stops connect again. */
const from =
  (world: World) =>
  async <A, E>(
    what: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
    later = 0
  ) => {
    const { close, run } = open(world);
    const exit = await run(
      Effect.gen(function* started() {
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.gen(function* at() {
          yield* TestClock.setTime(now + later);
          return yield* what;
        }).pipe(Effect.provide(Layer.provideMerge(noPage, TestClock.layer())));
      })
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };

/** Whoever runs the engine sets Google's app up, once. */
const setUp = Effect.gen(function* setUp() {
  yield* services.set(mail.id, mail);
  yield* services.set(sleep.id, sleep);
  yield* addClientLive.handler({
    client_id: "the-app",
    name: "The app",
    suite: "google",
  });
});

/** Presses Connect on the page for mail and what else is named: the provider's first page. */
const press = (also: readonly string[] = []) =>
  Effect.gen(function* pressed() {
    const input = { service: mail.id, services: [mail.id, ...also] };
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
      console: CONSOLE,
    });
    assert.ok("url" in started);
    return started;
  });

const answer = (url: string) => {
  const sent = provider.consent(url);
  return {
    send: callbackPageLive.handler({ headers: {}, query_params: sent }),
    sent,
  };
};

/** Runs `what` while the clock goes on by itself: the provider answers in real time. */
const asTimePasses = <A, E, R>(what: Effect.Effect<A, E, R>) =>
  Effect.gen(function* passing() {
    const running = yield* what.pipe(Effect.forkChild);
    while (running.pollUnsafe() === undefined) {
      yield* TestClock.adjust("100 millis");
      yield* Effect.promise(async () => {
        await setImmediate();
      });
    }
    return yield* Fiber.join(running);
  });

/** What the person's browser ends at, once no page asked how it ended. */
const ends = (send: ReturnType<typeof callbackPageLive.handler>) =>
  asTimePasses(send.pipe(Effect.flatMap(landed)));

const connected = Effect.map(accountsOf(), (all) =>
  all.map((record) => `${record.service}/${record.account} ${record.status}`)
);

test("an answer that comes after a restart connects the account, and the tab goes back to its console", async () => {
  const after = from(makeWorld({ consoles }));
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const back = await after(
    Effect.gen(function* finishes() {
      const page = yield* ends(answer(url).send);
      assert.deepEqual(yield* connected, ["google/main connected"]);
      assert.equal(
        (yield* accountAttemptLive.handler({ attempt })).state,
        "done"
      );
      return page;
    }),
    180_000
  );
  assert.equal(
    back.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
});

test("a page that stayed open goes on asking how it stands: waiting, then ran out", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const status = accountAttemptLive.handler({ attempt });
  assert.deepEqual(await after(status, 60_000), {
    service: mail.id,
    state: "waiting",
  });
  const late = await after(status, 11 * 60_000);
  assert.ok(late.state === "failed");
  assert.equal(late.reason.key, "sign-in.expired");
  // Used up, it is not said to wait any more.
  await after(answer(url).send);
  const gone = { service: "", state: "gone" };
  assert.deepEqual(await after(status), gone);
  assert.deepEqual(
    await after(accountAttemptLive.handler({ attempt: "unknown" })),
    gone
  );
});

for (const [what, takeAway] of [
  [
    "a newer one replaced",
    (state: string) => SignIns.use((signIns) => signIns.forget(state)),
  ],
  [
    "another one overtook",
    (state: string) =>
      Effect.gen(function* overtakes() {
        const other = yield* press();
        yield* ends(answer(other.url).send);
        const [record] = yield* accountsOf("google");
        assert.ok(record !== undefined);
        const signIns = yield* SignIns;
        const ended = yield* signIns.overtaken(state, record);
        yield* deleteAccount(record);
        return ended;
      }),
  ],
] as const) {
  test(`a sign-in ${what} is not brought back by a restart: its answer connects nothing`, async () => {
    const world = makeWorld({ consoles });
    const { url } = await from(world)(
      Effect.gen(function* takenAway() {
        yield* setUp;
        const started = yield* press();
        const state = new URL(started.url).searchParams.get("state") ?? "";
        assert.equal(yield* takeAway(state), true);
        return started;
      })
    );
    const page = await from(world)(ends(answer(url).send));
    assert.match(page.headers.location ?? page.body, /expired|took too long/u);
    assert.deepEqual(await from(world)(connected), []);
  });
}

test("a sign-in is used once: its answer again after another restart changes nothing", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  await after(send);
  assert.deepEqual(world.records("connect.sign-ins"), []);
  const asked = provider.tokenRequests;
  const page = await after(send.pipe(Effect.flatMap(landed)));
  assert.match(page.body, /took too long or was already finished/u);
  assert.equal(provider.tokenRequests, asked);
});

test("two answers at once after a restart finish it once", async () => {
  const after = from(makeWorld());
  const { url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  const asked = provider.tokenRequests;
  await after(Effect.all([send, send], { concurrency: "unbounded" }));
  assert.equal(provider.tokenRequests, asked + 1);
  assert.deepEqual(await after(connected), ["google/main connected"]);
});

test("a press goes on to its next page after a restart between two, for the same person", async () => {
  const after = from(makeWorld({ consoles }));
  const { attempt, url } = await after(
    Effect.andThen(setUp, press([sleep.id]))
  );
  const step = await after(answer(url).send.pipe(Effect.flatMap(landed)));
  const next = step.headers.refresh?.split("; url=")[1] ?? "";
  assert.equal(new URL(next).searchParams.get("scope"), "sleep");
  const page = await after(ends(answer(next).send));
  assert.equal(
    page.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
  const accounts = await after(connected);
  assert.deepEqual(accounts.toSorted(), [
    "google-health/main connected",
    "google/main connected",
  ]);
});

const rename = (to: string) =>
  renameAccountLive.handler({ account: "main", service: "google", to });

/** Each account's stored name, and the one its person gave it. */
const names = Effect.map(accountsOf(), (all) =>
  Object.fromEntries(
    all.map(({ account, service, title }) => [`${service}/${account}`, title])
  )
);

test("an account renamed while its sign-in waits through a restart keeps its new name, and stays one account", async () => {
  const after = from(makeWorld({ consoles }));
  const first = await after(Effect.andThen(setUp, press([sleep.id])));
  const step = await after(answer(first.url).send.pipe(Effect.flatMap(landed)));
  const next = step.headers.refresh?.split("; url=")[1] ?? "";
  // Between two pages of one press, with a restart on either side.
  await after(rename("work"));
  await after(ends(answer(next).send));
  assert.deepEqual(await after(names), {
    "google-health/main": undefined,
    "google/main": "work",
  });
  // And while the same account is signed in again.
  const again = await after(press());
  await after(rename("office"));
  await after(ends(answer(again.url).send));
  assert.deepEqual(await after(names), {
    "google-health/main": undefined,
    "google/main": "office",
  });
});

const leaves = (...ids: string[]) =>
  leaveOutServicesLive.handler({
    account: "main",
    left_out: ids,
    service: mail.id,
  });

test("a service left out before a sign-in and once more after a restart is not turned on by it", async () => {
  const after = from(makeWorld({ consoles }));
  const files = part("files", "google");
  const urls = await after(
    Effect.gen(function* begun() {
      yield* setUp;
      yield* services.set(files.id, files);
      yield* ends(answer((yield* press()).url).send);
      yield* leaves(files.id);
      const signIns = yield* SignIns;
      return {
        late: yield* signIns.begin(files, "main", []),
        turnsOn: yield* signIns.begin(files, "main", []),
      };
    })
  );
  const onNow = Effect.map(accountsOf("google"), (all) =>
    all.map((record) => Object.keys(onOf(record)).toSorted())
  );
  // Left out before both began: that one is still turned on after a restart.
  await after(ends(answer(urls.turnsOn).send));
  assert.deepEqual(await after(onNow), [["files", "mail"]]);
  await after(leaves(files.id));
  await after(ends(answer(urls.late).send));
  assert.deepEqual(await after(onNow), [["mail"]]);
});

test("a service that was on when a sign-in began, and is off after a restart, is not turned on by it", async () => {
  const after = from(makeWorld({ consoles }));
  const files = part("files", "google");
  const photos = part("photos", "google");
  const late = await after(
    Effect.gen(function* begun() {
      yield* setUp;
      yield* services.set(files.id, files);
      yield* services.set(photos.id, photos);
      yield* ends(answer((yield* press([files.id])).url).send);
      return yield* (yield* SignIns).begin(photos, "main", []);
    })
  );
  // Off, and nothing is left that says who took it out.
  await after(
    Effect.gen(function* off() {
      const record = yield* findAccount("google", "main");
      yield* updateAccount(record, (current) => ({
        ...current,
        on: { mail: onOf(current).mail ?? "" },
      }));
    })
  );
  await after(ends(answer(late).send));
  const record = await after(findAccount("google", "main"));
  assert.deepEqual(Object.keys(onOf(record)), ["mail"]);
});

test("what a page did not give is still known by its id after a restart, and not named once taken out", async () => {
  const after = from(makeWorld({ consoles }));
  const projects = part("projects", "google-cloud");
  const last = await after(
    Effect.gen(function* declined() {
      yield* setUp;
      yield* services.set(projects.id, projects);
      const signIns = yield* SignIns;
      const { url } = yield* press([projects.id, sleep.id]);
      const first = yield* signIns.finish(provider.consent(url));
      assert.ok(first.next !== undefined);
      const second = yield* signIns.finish({
        error: "access_denied",
        state: first.next.state,
      });
      assert.ok(second.next !== undefined);
      return second.next;
    })
  );
  const done = await after(
    Effect.gen(function* ended() {
      const signIns = yield* SignIns;
      yield* services.set(projects.id, { ...projects, name: "Renamed" });
      yield* leaves(projects.id);
      yield* signIns.revive(last.state, () => Effect.void);
      return yield* signIns.finish(provider.consent(last.url));
    })
  );
  assert.deepEqual(done.withheld, []);
});

test("one that ran out says so and is one press from starting again", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  // Its console is known: the row there says that it ran out.
  const page = await after(
    Effect.gen(function* tooLate() {
      const shown = yield* ends(send);
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.ok(status.state === "failed");
      assert.equal(status.reason.key, "sign-in.expired");
      return shown;
    }),
    11 * 60_000
  );
  assert.equal(
    page.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
  assert.deepEqual(await after(connected), []);
  // Not known any more: connect's own page has the button.
  const own = await after(send.pipe(Effect.flatMap(landed)));
  assert.ok(
    own.body.includes(
      `<a class="button" href="${CONSOLE}/#/connect-accounts">Try again</a>`
    ),
    own.body
  );
});

test("what is kept tells nobody who reads it the sign-in, and goes when nobody comes back", async () => {
  const world = makeWorld();
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const kept = JSON.stringify(world.records("connect.sign-ins"));
  const state = new URL(url).searchParams.get("state") ?? "";
  assert.ok(state.length > 20);
  for (const secret of [state, attempt, "verifier", "the-app", "google"]) {
    assert.ok(!kept.includes(secret), secret);
  }
  await after(press(), 2 * 60 * 60_000);
  assert.equal(world.records("connect.sign-ins").length, 1);
});

test("a record connect did not make is no sign-in, whoever knows its state", async () => {
  // Two engines: what one keeps opens with that one's own key alone.
  const theirs = makeWorld();
  const { url } = await from(theirs)(Effect.andThen(setUp, press()));
  const [record] = theirs.records("connect.sign-ins");
  const ours = makeWorld();
  const after = from(ours);
  await after(
    Effect.gen(function* plants() {
      yield* setUp;
      const { name } = Schema.decodeUnknownSync(
        Schema.Struct({ name: Schema.String })
      )(record);
      yield* call(stateSet, {
        key: name,
        scope: "connect.sign-ins",
        value: record,
      });
    })
  );
  const asked = provider.tokenRequests;
  const page = await after(answer(url).send.pipe(Effect.flatMap(landed)));
  assert.match(page.body, /took too long/u);
  assert.equal(provider.tokenRequests, asked);
  assert.deepEqual(await after(connected), []);
});

test("while the store does not answer the page asks again, and the sign-in is not used up", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  world.readsDown = true;
  const page = await after(send);
  assert.match(page.body, /Finishing the sign-in/u);
  assert.equal(page.headers.refresh, "2");
  assert.ok(!page.body.includes("Try again"));
  // Half a minute later it says so, and offers the way back, while it goes on asking.
  const long = await after(send, 31_000);
  assert.match(long.body, /takes longer than it should/u);
  assert.ok(
    long.body.includes(
      `<a class="button" href="${CONSOLE}/#/connect-accounts">Try again</a>`
    ),
    long.body
  );
  assert.equal(long.headers.refresh, "5");
  world.readsDown = false;
  await after(send);
  assert.deepEqual(await after(connected), ["google/main connected"]);
});

test("a key that cannot be read ends the wait once the sign-in's time is over", async () => {
  const world = makeWorld();
  const after = from(world);
  const { url } = await after(Effect.andThen(setUp, press()));
  world.forbidden.add(KEY_NAME);
  const shown = answer(url).send.pipe(Effect.flatMap(landed));
  const early = await after(shown);
  assert.match(early.body, /Finishing the sign-in/u);
  const late = await after(shown, 11 * 60_000);
  assert.match(late.body, /took too long/u);
  assert.equal(late.headers.refresh, undefined);
});

test("a token store that hangs delays no start for long, and only a restart loses that sign-in", async () => {
  const world = makeWorld();
  const after = from(world);
  await after(setUp);
  world.hangs.add(KEY_NAME);
  const { url } = await after(asTimePasses(press()));
  assert.ok(URL.canParse(url));
  assert.deepEqual(world.records("connect.sign-ins"), []);
});

test("two starts at once make one key, and a key replaced since is read anew", async () => {
  const world = makeWorld();
  const after = from(world);
  const urls = await after(
    Effect.gen(function* starts() {
      yield* setUp;
      const signIns = yield* SignIns;
      const both = yield* Effect.all(
        [signIns.start(mail, "one"), signIns.start(mail, "two")],
        { concurrency: "unbounded" }
      );
      // As an operator who deletes it: the next sign-in has a key that is stored.
      world.secrets.delete(KEY_NAME);
      world.tell(KEY_NAME);
      while (!world.secrets.has(KEY_NAME)) {
        yield* Effect.yieldNow;
        yield* signIns.start(sleep, "three");
      }
      const last = yield* signIns.start(mail, "four");
      return [...both.map(({ url }) => url), last.url];
    })
  );
  const [one = "", , four = ""] = urls;
  await after(answer(four).send);
  assert.deepEqual(await after(connected), ["google/four connected"]);
  // The one sealed with the key that is gone ran into nothing: it is started again.
  const page = await after(answer(one).send.pipe(Effect.flatMap(landed)));
  assert.match(page.body, /took too long/u);
});

test("a used sign-in that could not be removed is taken by nobody else, and goes with the next start", async () => {
  let stuck = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    stuck && functionId === stateTake.id && inScope("connect.sign-ins")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  const after = from(world);
  const { url } = await after(Effect.andThen(setUp, press()));
  stuck = true;
  const { send } = answer(url);
  await after(ends(send));
  assert.deepEqual(await after(connected), ["google/main connected"]);
  const asked = provider.tokenRequests;
  await after(ends(send));
  assert.equal(provider.tokenRequests, asked);
  stuck = false;
  await after(press());
  assert.equal(world.records("connect.sign-ins").length, 1);
});

test("a state worker that hangs holds up neither a start nor an answer for long", async () => {
  let hangs = false;
  // Only what the calls hung: the clock goes on too while the provider answers in real time, however
  // long a busy machine takes for that.
  let hung = 0;
  const hang = Effect.gen(function* hang() {
    const began = yield* Clock.currentTimeMillis;
    return yield* Effect.never.pipe(
      Effect.ensuring(
        Effect.gen(function* over() {
          hung += (yield* Clock.currentTimeMillis) - began;
        })
      )
    );
  });
  const world = makeWorld({}, ({ payload }, proceed) =>
    hangs && inScope("connect.sign-ins")(payload) ? hang : proceed
  );
  const after = from(world);
  await after(setUp);
  hangs = true;
  const spent = await after(
    Effect.gen(function* signsIn() {
      const { url } = yield* asTimePasses(press());
      const start = hung;
      yield* asTimePasses(answer(url).send);
      assert.deepEqual(yield* connected, ["google/main connected"]);
      return { answer: hung - start, start };
    })
  );
  assert.ok(spent.start > 0 && spent.answer > 0, "neither met the hang");
  // Two waits of 2 seconds for the start and four for the answer: one more is one too many.
  assert.ok(spent.start < 6000, `the start took ${spent.start} ms`);
  assert.ok(spent.answer < 10_000, `the answer took ${spent.answer} ms`);
});

test("one finished without a restart is used up too, though it could not be removed", async () => {
  let stuck = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    stuck && functionId === stateTake.id && inScope("connect.sign-ins")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  const after = from(world);
  const send = await after(
    Effect.gen(function* finishes() {
      yield* setUp;
      const { url } = yield* press();
      stuck = true;
      const once = answer(url).send;
      yield* asTimePasses(once);
      return once;
    })
  );
  const asked = provider.tokenRequests;
  await after(ends(send));
  assert.equal(provider.tokenRequests, asked);
  assert.deepEqual(await after(connected), ["google/main connected"]);
});

test("a state worker that is away for the second page ends the press with the first", async () => {
  let away = false;
  const world = makeWorld({ consoles }, ({ payload }, proceed) =>
    away && inScope("connect.accounts")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  const after = from(world);
  await after(
    Effect.gen(function* secondPage() {
      yield* setUp;
      const { attempt, url } = yield* press([sleep.id]);
      const step = yield* asTimePasses(
        answer(url).send.pipe(Effect.flatMap(landed))
      );
      const next = step.headers.refresh?.split("; url=")[1] ?? "";
      away = true;
      const page = yield* ends(answer(next).send);
      away = false;
      assert.equal(
        page.headers.location,
        `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
      );
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.equal(status.state, "done");
      assert.deepEqual(yield* connected, ["google/main connected"]);
    })
  );
});

test("a state worker that cannot say a sign-in is used up finishes none, and one forgotten stays so", async () => {
  let down = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    down &&
    (functionId === stateTake.id || functionId === stateSwap.id) &&
    inScope("connect.sign-ins")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  const after = from(world);
  const first = await after(Effect.andThen(setUp, press()));
  await after(
    Effect.gen(function* forgets() {
      const { state, url } = yield* (yield* SignIns).start(mail, "main");
      down = true;
      const forgetting = yield* (yield* SignIns)
        .forget(state)
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(forgetting);
      down = false;
      const page = yield* answer(url).send.pipe(Effect.flatMap(landed));
      assert.match(page.body, /took too long/u);
    })
  );
  down = true;
  const asked = provider.tokenRequests;
  await after(answer(first.url).send);
  assert.equal(provider.tokenRequests, asked);
  assert.deepEqual(await after(connected), []);
});

test("a sign-in the person declined stays over after a restart, though it could not be marked used", async () => {
  let down = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    down && functionId === stateSwap.id && inScope("connect.sign-ins")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  const after = from(world);
  const url = await after(
    Effect.gen(function* declines() {
      yield* setUp;
      const started = yield* press();
      const { state = "" } = provider.consent(started.url);
      down = true;
      yield* asTimePasses(
        callbackPageLive.handler({
          headers: {},
          query_params: { error: "access_denied", state },
        })
      );
      down = false;
      return started.url;
    })
  );
  await after(asTimePasses(answer(url).send));
  assert.deepEqual(await after(connected), []);
});

test("a state worker that hangs answers no question about a sign-in from before a restart, within seconds", async () => {
  let hangs = false;
  const world = makeWorld({}, ({ payload }, proceed) =>
    hangs && inScope("connect.sign-ins")(payload) ? Effect.never : proceed
  );
  const after = from(world);
  const { attempt } = await after(Effect.andThen(setUp, press()));
  hangs = true;
  await after(
    Effect.gen(function* asks() {
      const began = yield* Clock.currentTimeMillis;
      const said = yield* asTimePasses(
        accountAttemptLive.handler({ attempt }).pipe(Effect.exit)
      );
      // Not "gone": nobody could say.
      assert.ok(Exit.isFailure(said));
      assert.ok((yield* Clock.currentTimeMillis) - began <= 3000);
      hangs = false;
      const { state } = yield* accountAttemptLive.handler({ attempt });
      assert.equal(state, "waiting");
    })
  );
});

test("one started from a link is followed by the link's id, and leads back to the console it named", async () => {
  const after = from(makeWorld({ consoles }));
  const { attempt, page } = await after(
    Effect.andThen(
      setUp,
      posted({ account: "main", console: CONSOLE, service: mail.id })
    )
  );
  const status = accountAttemptLive.handler({ attempt });
  assert.deepEqual(await after(status), { service: mail.id, state: "waiting" });
  const { back, ended } = await after(
    Effect.gen(function* finishes() {
      const { send } = answer(page.headers?.location ?? "");
      return { back: yield* ends(send), ended: yield* status };
    })
  );
  assert.deepEqual(ended, { account: "main", service: mail.id, state: "done" });
  assert.ok(
    back.headers.location?.startsWith(`${CONSOLE}/#/connect-accounts/`) ===
      true,
    back.headers.location
  );
});

test("a console no longer listed is not gone back to", async () => {
  const state = memoryState();
  const listed = makeWorld({ consoles }, undefined, state);
  const { url } = await from(listed)(Effect.andThen(setUp, press()));
  const unlisted = makeWorld({}, undefined, state);
  for (const [name, value] of listed.secrets) {
    unlisted.secrets.set(name, value);
  }
  const { close, run } = open(unlisted);
  onTestFinished(close);
  const exit = await run(answer(url).send.pipe(Effect.flatMap(landed)));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!JSON.stringify(exit.value).includes(CONSOLE));
});

test("a state worker that keeps nothing costs only the restart", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* finishes() {
      yield* setUp;
      const { url } = yield* press();
      world.lose("connect.sign-ins");
      yield* answer(url).send;
      return yield* connected;
    })
  );
  assert.deepEqual(exit, Exit.succeed(["google/main connected"]));
});
