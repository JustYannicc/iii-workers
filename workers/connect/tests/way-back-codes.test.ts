// The way back for a sign-in by code (Plex's PIN, Amazon's device, AWS's): the page that waits with
// the code sends its tab to the console the sign-in was started in, however it ended.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve, waitFor } from "iii-effect";
import { stateGet, stateKeys, stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import { attemptEnded } from "../src/contracts.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import { startPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { POLL_SECONDS } from "./amazon-stand-in.ts";
import { as, OWNER, SERVICE, settled, setUp } from "./amazon-world.ts";
import { landed, posted } from "./attempt-checks.ts";
import { describeAws, startAwsStandIn } from "./aws-stand-in.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { describePin, startPinStandIn, TOKEN } from "./pin-stand-in.ts";

const CONSOLE = "https://console.example.com/";
const consoles = [CONSOLE];

/** The console page is still open: it asks how the sign-in ended when it hears that it did. */
const openPage = serve(
  implement(attemptEnded, (event) =>
    accountAttemptLive.handler(event).pipe(Effect.as(event))
  )
);

/** The page with the code reloads itself: once the sign-in ended, its tab goes back. */
const goesBack = (
  service: string,
  started: Effect.Success<ReturnType<typeof posted>>,
  state: "done" | "failed"
) =>
  Effect.gen(function* reloads() {
    const url = new URL(started.page.headers?.location ?? "");
    const page = yield* startPageLive.handler({
      headers: {},
      query_params: Object.fromEntries(url.searchParams),
    });
    assert.equal(page.status_code, 302, page.body);
    const status = yield* accountAttemptLive.handler({
      attempt: started.attempt,
    });
    assert.equal(status.state, state);
    const shown = yield* landed(page);
    assert.match(shown.body, /window\.close/u);
    assert.ok(
      (shown.headers.refresh ?? "").startsWith(
        `1; url=${CONSOLE}#/connect-accounts/${service}/`
      ),
      shown.headers.refresh
    );
  }).pipe(Effect.provide(openPage));

const idIn = (
  { page }: Effect.Success<ReturnType<typeof posted>>,
  name: string
) => new URL(page.headers?.location ?? "").searchParams.get(name) ?? "";

const ended = (state: Effect.Effect<{ readonly _tag: string } | undefined>) =>
  waitFor(
    "the sign-in by code to end",
    state.pipe(Effect.map((now) => now?._tag !== "Waiting")),
    { within: "10 seconds" }
  );

for (const outcome of ["done", "failed"] as const) {
  test(`a PIN sign-in goes back (${outcome})`, async () => {
    const stand = await startPinStandIn();
    const { close, run } = open(makeWorld({ consoles }));
    onTestFinished(async () => {
      await close();
      await stand.close();
    });
    const plex = describePin(stand.url);
    if (outcome === "failed") {
      stand.pollAs = { status: 401, times: 1 };
    }
    const exit = await run(
      Effect.gen(function* pin() {
        yield* services.set(plex.id, plex);
        const started = yield* posted({
          account: "home",
          console: CONSOLE,
          service: plex.id,
        });
        stand.confirmed = outcome === "done";
        yield* ended((yield* PinSignIns).state(idIn(started, "pin")));
        yield* goesBack(plex.id, started, outcome);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  });

  test(`an Amazon sign-in goes back (${outcome})`, async () => {
    const { run, service, stand } = await setUp({ consoles });
    stand.pending = outcome === "done" ? 1 : 1000;
    const exit = await run(
      Effect.gen(function* amazon() {
        yield* registerServiceLive.handler(service).pipe(as(OWNER));
        const started = yield* posted({
          account: "us",
          console: CONSOLE,
          service: SERVICE,
        });
        const id = idIn(started, "amazon");
        if (outcome === "failed") {
          // Nobody enters the code: it runs out.
          yield* TestClock.adjust("11 minutes");
          yield* ended((yield* AmazonSignIns).state(id));
        } else {
          yield* settled(id);
        }
        yield* goesBack(SERVICE, started, outcome);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  });

  test(`an AWS sign-in goes back (${outcome})`, async () => {
    const stand = await startAwsStandIn();
    const { close, run } = open(makeWorld({ consoles, oidc: () => stand.url }));
    onTestFinished(async () => {
      await close();
      await stand.close();
    });
    stand.answer = outcome === "done" ? "approve" : "decline";
    const exit = await run(
      Effect.gen(function* aws() {
        yield* registerServiceLive.handler(describeAws(stand)).pipe(as("aws"));
        const started = yield* posted({
          account: "work",
          console: CONSOLE,
          service: "aws",
          site: "https://example.eu-west-1.portal.amazonaws.com",
        });
        yield* ended((yield* DeviceSignIns).state(idIn(started, "device")));
        yield* goesBack("aws", started, outcome);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  });
}

test("a PIN that runs out goes back though plex.tv was slow to give it, and the row says why", async () => {
  const stand = await startPinStandIn();
  const { close, run } = open(makeWorld({ consoles, sign_in_minutes: 0.03 }));
  onTestFinished(async () => {
    await close();
    await stand.close();
  });
  const plex = describePin(stand.url);
  stand.startAfterMs = 700;
  const exit = await run(
    Effect.gen(function* runsOut() {
      yield* services.set(plex.id, plex);
      const started = yield* posted({
        account: "home",
        console: CONSOLE,
        service: plex.id,
      });
      // The page asks all along, as Connections does.
      const read = accountAttemptLive.handler({ attempt: started.attempt });
      const context = yield* Effect.context<Effect.Services<typeof read>>();
      yield* waitFor(
        "the attempt to end",
        read.pipe(
          Effect.map(({ state }) => state !== "waiting"),
          Effect.orDie,
          Effect.provideContext(context)
        ),
        { within: "10 seconds" }
      );
      const status = yield* read;
      assert.ok(status.state === "failed", status.state);
      assert.equal(status.reason.key, "pin-sign-in.expired");
      // The page with the code reloads every few seconds: by the next time it is over there too.
      yield* ended((yield* PinSignIns).state(idIn(started, "pin")));
      yield* goesBack(plex.id, started, "failed");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** The state worker's calls that only read. */
const READS = new Set<string>([stateGet.id, stateKeys.id, stateList.id]);

test("an Amazon code accepted at the last moment is not said to have run out while the account is saved", async () => {
  let saving = false;
  const { run, service, stand } = await setUp(
    // The code lasts just past the first time Amazon is asked.
    { sign_in_minutes: (POLL_SECONDS + 1) / 60 },
    ({ functionId, payload }, proceed) =>
      !READS.has(functionId) && inScope("connect.accounts")(payload)
        ? Effect.sync(() => {
            saving = true;
          }).pipe(
            Effect.andThen(Effect.sleep("5 seconds")),
            Effect.andThen(proceed)
          )
        : proceed
  );
  stand.pending = 0;
  const exit = await run(
    Effect.gen(function* lastMoment() {
      yield* registerServiceLive.handler(service).pipe(as(OWNER));
      const { attempt } = yield* posted({ account: "us", service: SERVICE });
      yield* TestClock.adjust(`${POLL_SECONDS} seconds`);
      yield* waitFor("the account to be saved", () => saving, {
        within: "10 seconds",
      });
      yield* TestClock.adjust("2 seconds");
      const during = yield* accountAttemptLive.handler({ attempt });
      yield* TestClock.adjust("20 seconds");
      return { during };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.during.state, "waiting");
});

for (const crashes of [false, true]) {
  test(`a PIN confirmed at the last moment is saved, however slow (${crashes ? "a crash ends it" : "it connects"})`, async () => {
    const stand = await startPinStandIn();
    let reached = false;
    const world = makeWorld(
      { sign_in_minutes: 0.04 },
      ({ functionId, payload }, proceed) => {
        // Once the token is there, saving reads the accounts and then writes one.
        const saving =
          inScope("connect.accounts")(payload) &&
          stand.seen.some(({ token }) => token === TOKEN);
        if (!saving || (!crashes && READS.has(functionId))) {
          return proceed;
        }
        reached = true;
        return crashes
          ? Effect.die(new Error("the state worker is away"))
          : proceed.pipe(Effect.delay("2500 millis"));
      }
    );
    const { close, run } = open(world);
    onTestFinished(async () => {
      await close();
      await stand.close();
    });
    const plex = describePin(stand.url);
    stand.confirmed = true;
    const exit = await run(
      Effect.gen(function* lastMoment() {
        yield* services.set(plex.id, plex);
        const started = yield* posted({ account: "home", service: plex.id });
        yield* ended((yield* PinSignIns).state(idIn(started, "pin")));
        return yield* accountAttemptLive.handler({ attempt: started.attempt });
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.ok(reached);
    const { value } = exit;
    if (crashes) {
      assert.ok(value.state === "failed", value.state);
      assert.equal(value.reason.key, "pin-sign-in.not-saved");
    } else {
      assert.equal(value.state, "done");
    }
  });
}
