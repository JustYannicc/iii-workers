import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { loggerLayer, withLogger } from "evlog/effect";
import { call } from "iii-effect";
import { afterAll, test } from "vitest";

import { BrowserFailed } from "../src/browser.ts";
import type { Tab } from "../src/browser.ts";
import {
  handOverCancel,
  handOverStart,
  handOverStatus,
  register,
  handOverOnDone,
} from "../src/contracts.ts";
import {
  cancelHandOver,
  readHandOver,
  startHandOver,
} from "../src/hand-over.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { asWorker, harness, until } from "./harness.ts";
import type { Intercepted } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

interface Received {
  readonly authorization: string | undefined;
  readonly body: Readonly<Record<string, string>>;
  readonly url: string;
}

interface BridgeAnswer {
  readonly body: unknown;
  readonly status: number;
}

const startBridge = async () => {
  const requests: Received[] = [];
  let answer = (_request: Received): BridgeAnswer => ({
    body: {
      type: "m.login.password",
      step_id: "step-1",
      user_login_id: "@ada:example.org",
      unexpected: "discarded",
    },
    status: 200,
  });
  const server = createServer((request, response) => {
    void (async () => {
      const raw = await text(request);
      let body: Record<string, string> = {};
      try {
        const parsed: unknown = JSON.parse(raw);
        body = Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.String)
        )(parsed);
      } catch {
        body = {};
      }
      const received: Received = {
        authorization: request.headers.authorization,
        body,
        url: request.url ?? "/",
      };
      requests.push(received);
      const result = answer(received);
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(JSON.stringify(result.body));
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    get requests() {
      return requests;
    },
    origin: `http://127.0.0.1:${port}`,
    answer: (next: (request: Received) => BridgeAnswer) => {
      answer = next;
    },
    reset: () => {
      requests.length = 0;
      answer = () => ({
        body: {
          type: "m.login.password",
          step_id: "step-1",
          user_login_id: "@ada:example.org",
          unexpected: "discarded",
        },
        status: 200,
      });
    },
    close: async () => {
      const closed = once(server, "close");
      server.closeAllConnections();
      server.close();
      await closed;
    },
  };
};

const site = await startStandIn();
const bridge = await startBridge();
const BEARER = "bridge bearer stays private";
const vault = { BRIDGE_AUTH: BEARER };
const cookieField = { from: "cookie" as const, key: "sid", name: "session" };

afterAll(async () => {
  await bridge.close();
  await site.close();
});

const input = (patch: Partial<typeof handOverStart.input.Type> = {}) => ({
  auth: "secret://BRIDGE_AUTH",
  fields: [cookieField],
  sign_in: {
    done: `${site.origin}/account`,
    url: `${site.origin}/login`,
  },
  site: "stand-in",
  to: {
    origin: bridge.origin,
    path: "/_matrix/provision/v1/login",
    query: { device: "Phone 8", next: "/step" },
  },
  ...patch,
});

const setup = (
  options: {
    readonly handOver?: Readonly<Record<string, readonly string[]>>;
    readonly onCall?: (request: Intercepted) => void;
    readonly testClock?: boolean;
  } = {}
) => {
  const base = {
    handOver: options.handOver ?? { "stand-in-shop": [bridge.origin] },
    testClock: options.testClock === true,
    vault,
  };
  if (options.onCall === undefined) {
    return harness(base);
  }
  return harness({ ...base, onCall: options.onCall });
};

const registered = () => call(register, describeStandIn(site.origin));

const personSignsIn = (tab: Tab) =>
  Effect.gen(function* signIn() {
    const email = yield* tab.locate({ css: "#email" }, true);
    assert.equal(email._tag, "Some");
    yield* tab.type(USER);
    const password = yield* tab.locate({ css: "#pw" }, true);
    assert.equal(password._tag, "Some");
    yield* tab.type(PASSWORD);
    const submit = yield* tab.locate({ css: "button[type=submit]" }, false);
    assert.equal(submit._tag, "Some");
    if (submit._tag === "Some") {
      yield* tab.click(submit.value);
    }
  });

const eventText = (events: readonly unknown[]) => JSON.stringify(events);

const withTestLogger = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    withLogger("web-sessions::hand-over-test"),
    Effect.provide(loggerLayer())
  );

test("sign-in cookies go once to the listed bridge and the status only carries its next step", async () => {
  bridge.reset();
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab, "the private tab is open");
      assert.deepEqual(h.browser.opens[0], { ttlMs: 60_000, visible: true });
      yield* personSignsIn(tab);
      const status = yield* until(
        "the bridge submission",
        call(handOverStatus, { id: started.id }),
        (seen) => seen.state !== "waiting"
      );
      return { started, status };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  if (result._tag !== "Success") {
    return;
  }
  assert.deepEqual(result.success.status, {
    id: result.success.started.id,
    next: {
      type: "m.login.password",
      step_id: "step-1",
      user_login_id: "@ada:example.org",
    },
    state: "submitted",
    status: 200,
  });
  assert.equal(bridge.requests.length, 1);
  const [received] = bridge.requests;
  assert.ok(received);
  assert.equal(received.authorization, `Bearer ${BEARER}`);
  assert.equal(
    received.url,
    "/_matrix/provision/v1/login?device=Phone+8&next=%2Fstep"
  );
  assert.deepEqual(Object.keys(received.body), ["session"]);
  const { session: cookieValue } = received.body;
  assert.ok(cookieValue !== undefined && cookieValue !== "");
  const visible = `${JSON.stringify(result.success)}\n${eventText(h.events)}`;
  assert.equal(visible.includes(cookieValue), false);
  assert.equal(visible.includes(BEARER), false);
  assert.ok(
    h.events.some((event) => JSON.stringify(event).includes(handOverOnDone.id)),
    "the completion event was called"
  );
  assert.equal(h.browser.opened.open, 0, "the tab closed after the one POST");
});

// mautrix-go v0.31.0 bridgev2/login.go:150,421. Only the login id leaves the nested object.
test("a completed hand-over returns the nested login id with no other account details", async () => {
  bridge.reset();
  bridge.answer(() => ({
    body: {
      type: "complete",
      complete: { user_login_id: "account-id", unexpected: "discarded" },
    },
    status: 200,
  }));
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab);
      yield* personSignsIn(tab);
      return yield* until(
        "completion",
        call(handOverStatus, { id: started.id }),
        (seen) => seen.state !== "waiting"
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.next, {
    type: "complete",
    user_login_id: "account-id",
  });
});

test("an HTTPS bridge origin is accepted at start", async () => {
  bridge.reset();
  const origin = "https://bridge.example.com:8443";
  const h = setup({ handOver: { "stand-in-shop": [origin] } });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(
        handOverStart,
        input({ to: { origin, path: "/login" } })
      );
      const cancelled = yield* call(handOverCancel, { id: started.id });
      return { cancelled, started };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.deepEqual(result.success.cancelled, { cancelled: true });
  }
  assert.equal(h.browser.opened.open, 0);
  assert.equal(bridge.requests.length, 0);
});

test("non-loopback HTTP is refused at start without echoing the origin", async () => {
  bridge.reset();
  const origin = "http://example.com:29327";
  const h = setup({ handOver: { "stand-in-shop": [origin] } });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      return yield* Effect.flip(
        call(handOverStart, input({ to: { origin, path: "/login" } }))
      );
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.equal(result.success._tag, "NotAllowed");
    assert.equal(JSON.stringify(result.success).includes(origin), false);
  }
  assert.equal(h.browser.opened.count, 0);
  assert.equal(bridge.requests.length, 0);
});

test("the caller must own the site, including when it is connect", async () => {
  bridge.reset();
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const connect = yield* Effect.flip(
        withTestLogger(asWorker(startHandOver(input()), "connect"))
      );
      const other = yield* Effect.flip(
        withTestLogger(asWorker(startHandOver(input()), "someone-else"))
      );
      return { connect, other };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  if (result._tag === "Success") {
    assert.equal(result.success.connect._tag, "NotAllowed");
    assert.equal(result.success.other._tag, "NotAllowed");
  }
  assert.equal(h.browser.opened.count, 0);
  assert.equal(bridge.requests.length, 0);
});

test("an unlisted origin, unsafe path, off-site sign-in, and unsupported source open nothing", async () => {
  bridge.reset();
  const unlisted = setup({ handOver: {} });
  const denied = await unlisted.run(
    Effect.gen(function* flow() {
      yield* registered();
      return yield* Effect.flip(call(handOverStart, input()));
    })
  );
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const badPath = yield* Effect.flip(
        call(
          handOverStart,
          input({ to: { origin: bridge.origin, path: "/../login" } })
        )
      );
      const queryPath = yield* Effect.flip(
        call(
          handOverStart,
          input({ to: { origin: bridge.origin, path: "/login?x=1" } })
        )
      );
      const offSite = yield* Effect.flip(
        call(
          handOverStart,
          input({
            sign_in: {
              done: `${site.origin}/account`,
              url: "https://outside.example.com/login",
            },
          })
        )
      );
      const offSiteDone = yield* Effect.flip(
        call(
          handOverStart,
          input({
            sign_in: {
              done: "https://outside.example.com/account",
              url: `${site.origin}/login`,
            },
          })
        )
      );
      const unsupported = yield* Effect.flip(
        call(
          handOverStart,
          input({
            fields: [
              { from: "local_storage", key: "session", name: "session" },
            ],
          })
        )
      );
      const unsupportedHeader = yield* Effect.flip(
        call(
          handOverStart,
          input({
            fields: [
              {
                from: "request_header",
                key: "authorization",
                name: "authorization",
              },
            ],
          })
        )
      );
      return {
        badPath,
        offSite,
        offSiteDone,
        queryPath,
        unsupported,
        unsupportedHeader,
      };
    })
  );
  assert.ok(denied._tag === "Success", JSON.stringify(denied));
  assert.equal(denied.success._tag, "NotAllowed");
  assert.ok(result._tag === "Success", JSON.stringify(result));
  if (result._tag === "Success") {
    assert.equal(result.success.badPath._tag, "NotAllowed");
    assert.equal(result.success.queryPath._tag, "NotAllowed");
    assert.equal(result.success.offSite._tag, "NotAllowed");
    assert.equal(result.success.offSiteDone._tag, "NotAllowed");
    assert.equal(result.success.unsupported._tag, "NotAllowed");
    assert.equal(result.success.unsupportedHeader._tag, "NotAllowed");
    assert.match(
      result.success.unsupported.message,
      /this source is not supported yet/u
    );
    assert.match(
      result.success.unsupportedHeader.message,
      /this source is not supported yet/u
    );
  }
  assert.equal(unlisted.browser.opened.count, 0);
  assert.equal(h.browser.opened.count, 0);
  assert.equal(bridge.requests.length, 0);
});

test("missing named cookies refuse without posting values", async () => {
  bridge.reset();
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(
        handOverStart,
        input({
          fields: [cookieField, { from: "cookie", key: "csrf", name: "csrf" }],
        })
      );
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab);
      yield* personSignsIn(tab);
      return yield* until(
        "the missing-cookie refusal",
        call(handOverStatus, { id: started.id }),
        (seen) => seen.state === "refused"
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  if (result._tag === "Success") {
    assert.equal(result.success.state, "refused");
    assert.match(result.success.reason ?? "", /csrf/u);
    assert.equal(eventText(h.events).includes("session-"), false);
  }
  assert.equal(bridge.requests.length, 0);
  assert.equal(h.browser.opened.open, 0);
});

for (const [what, expected] of [
  ["missing", "setup"],
  ["empty", "setup"],
  ["timeout", "temporary"],
  ["outage", "temporary"],
] as const) {
  test(`the ${what} credential result gives the caller a ${expected} failure`, async () => {
    let registeredSite = false;
    const h = harness({
      handOver: { "stand-in-shop": [bridge.origin] },
      secretsDown: ({ payload }) =>
        (registeredSite && what === "outage") ||
        (what === "timeout" &&
          Schema.is(
            Schema.Struct({ ref: Schema.Literal("secret://BRIDGE_AUTH") })
          )(payload)),
      vault: what === "empty" ? { BRIDGE_AUTH: "" } : {},
    });
    const result = await h.run(
      Effect.gen(function* open() {
        yield* registered();
        registeredSite = true;
        return yield* call(handOverStart, input());
      })
    );
    assert.ok(registeredSite);
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "SiteUnavailable"
    );
    assert.equal(result.failure.kind, expected);
    assert.equal(h.browser.opens.length, 0);
  });
}

test("a bridge credential reference stays with the site and account that first used it", async () => {
  bridge.reset();
  const h = setup();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(
        handOverStart,
        input({ account: "personal" })
      );
      const otherAccount = yield* Effect.flip(
        call(handOverStart, input({ account: "another" }))
      );
      yield* call(handOverCancel, { id: started.id });
      return otherAccount;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  if (result._tag === "Success") {
    assert.equal(result.success._tag, "NotAllowed");
  }
  assert.equal(h.browser.opens.length, 1);
  assert.equal(h.browser.opened.open, 0);
  assert.equal(bridge.requests.length, 0);
});

test("only the starter can read or cancel a waiting hand-over", async () => {
  bridge.reset();
  const h = setup();
  const started = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const opened = yield* call(handOverStart, input());
      const fromConnect = yield* Effect.flip(
        withTestLogger(asWorker(readHandOver({ id: opened.id }), "connect"))
      );
      const cancelFromConnect = yield* Effect.flip(
        withTestLogger(asWorker(cancelHandOver({ id: opened.id }), "connect"))
      );
      const stillWaiting = yield* call(handOverStatus, { id: opened.id });
      const cancelled = yield* call(handOverCancel, { id: opened.id });
      return {
        cancelFromConnect,
        cancelled,
        fromConnect,
        started: opened,
        stillWaiting,
      };
    })
  );
  assert.ok(started._tag === "Success", JSON.stringify(started));
  if (started._tag === "Success") {
    assert.equal(started.success.fromConnect._tag, "NotAllowed");
    assert.equal(started.success.cancelFromConnect._tag, "NotAllowed");
    assert.equal(started.success.stillWaiting.state, "waiting");
    assert.deepEqual(started.success.cancelled, { cancelled: true });
  }
  assert.equal(h.browser.opened.open, 0);
  assert.equal(bridge.requests.length, 0);
});

test("a hand-over expires after sign_in_minutes", async () => {
  bridge.reset();
  const h = setup({ testClock: true });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      yield* TestClock.adjust("1 minute");
      return yield* until(
        "the hand-over to expire",
        call(handOverStatus, { id: started.id }),
        (seen) => seen.state === "expired"
      );
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.equal(result.success.state, "expired");
  }
  assert.equal(bridge.requests.length, 0);
  assert.equal(h.browser.opened.open, 0);
});

/** What a look into the tab fails by now, if anything. */
interface Unseen {
  by?: "a login on the page" | "a refusal";
}

/** A hand-over in time the test moves, whose looks fail as `unseen.by` says while it says something. */
const unseenTab = () => {
  const unseen: Unseen = {};
  const browser = fakeBrowser({
    beforeProbe: async (): Promise<undefined> => {
      await Promise.resolve();
      if (unseen.by === "a refusal") {
        throw new BrowserFailed({ reason: "not yours", refused: true });
      }
      if (unseen.by === "a login on the page") {
        throw new BrowserFailed({ reason: "not now" });
      }
    },
  });
  const h = harness({
    browser,
    handOver: { "stand-in-shop": [bridge.origin] },
    settings: { sign_in_minutes: 5 },
    testClock: true,
    vault,
  });
  const started = registered().pipe(
    Effect.andThen(call(handOverStart, input()))
  );
  return { browser, h, started, unseen };
};

/** Its status after `seconds`, passed in short steps. */
const statusAfter = (id: string, seconds: number) =>
  Effect.gen(function* later() {
    for (let tick = 0; tick < seconds * 4; tick += 1) {
      yield* TestClock.adjust(250);
    }
    return yield* call(handOverStatus, { id });
  });

for (const [by, seconds] of [
  ["a refusal", 5],
  ["a login on the page", 120],
] as const) {
  test(`looks that fail for ${seconds} seconds by ${by} do not end a hand-over`, async () => {
    bridge.reset();
    const w = unseenTab();
    const result = await w.h.run(
      Effect.gen(function* flow() {
        const { id, tab } = yield* w.started;
        w.unseen.by = by;
        const during = yield* statusAfter(id, seconds);
        delete w.unseen.by;
        const open = w.browser.tabs.get(tab);
        assert.ok(open, "the tab is still open");
        yield* personSignsIn(open);
        const after = yield* until(
          "the bridge submission",
          statusAfter(id, 1),
          (seen) => seen.state !== "waiting"
        );
        return { after, during };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.during.state, "waiting");
    assert.equal(result.success.after.state, "submitted");
  });
}

for (const [how, seconds] of [
  ["nobody here may look at any more", 15],
  ["the person closed", 3],
] as const) {
  test(`a tab ${how} ends its hand-over within ${seconds} seconds`, async () => {
    bridge.reset();
    const w = unseenTab();
    const result = await w.h.run(
      Effect.gen(function* flow() {
        const { id } = yield* w.started;
        if (how === "the person closed") {
          w.browser.close();
        }
        w.unseen.by = "a refusal";
        return yield* statusAfter(id, seconds);
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.state, "refused");
    assert.equal(result.success.reason, "the hand-over could not be completed");
    assert.equal(bridge.requests.length, 0);
  });
}

test("bridge error text and malformed errcodes never reach output or events", async () => {
  const errorText = "bridge-error-text-marker-7f54";
  const malformedErrcode = "M_UNKNOWN\n";
  bridge.reset();
  bridge.answer(() => ({
    body: {
      errcode: malformedErrcode,
      error: errorText,
    },
    status: 400,
  }));
  const completion: unknown[] = [];
  const h = setup({
    onCall: ({ functionId, payload }) => {
      if (functionId === handOverOnDone.id) {
        completion.push(payload);
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab);
      yield* personSignsIn(tab);
      return yield* until(
        "the bridge error and completion event",
        call(handOverStatus, { id: started.id }),
        (seen) =>
          seen.state === "refused" &&
          completion.length > 0 &&
          h.events.some((event) =>
            JSON.stringify(event).includes(handOverOnDone.id)
          )
      );
    })
  );
  assert.equal(result._tag, "Success");
  const [request] = bridge.requests;
  assert.ok(request);
  const { session: cookieValue } = request.body;
  assert.ok(cookieValue !== undefined && cookieValue !== "");
  if (result._tag === "Success") {
    assert.equal(result.success.status, 400);
    assert.equal(
      result.success.reason,
      "the bridge refused the sign-in (HTTP 400)"
    );
    assert.equal(result.success.errcode, undefined);
    assert.deepEqual(completion, [result.success]);
  }
  assert.equal(eventText(h.events).includes(cookieValue), false);
  const visible = JSON.stringify({ completion, events: h.events, result });
  assert.equal(visible.includes(errorText), false);
  assert.equal(visible.includes(malformedErrcode), false);
  assert.equal(h.browser.opened.open, 0);
});

test("a valid bridge errcode is preserved separately from its fixed reason", async () => {
  bridge.reset();
  bridge.answer(() => ({
    body: { errcode: "M_UNKNOWN_TOKEN", error: "bridge text stays private" },
    status: 400,
  }));
  const completion: unknown[] = [];
  const h = setup({
    onCall: ({ functionId, payload }) => {
      if (functionId === handOverOnDone.id) {
        completion.push(payload);
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab);
      yield* personSignsIn(tab);
      return yield* until(
        "the valid bridge errcode and completion event",
        call(handOverStatus, { id: started.id }),
        (seen) =>
          seen.state === "refused" &&
          completion.length > 0 &&
          h.events.some((event) =>
            JSON.stringify(event).includes(handOverOnDone.id)
          )
      );
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.equal(result.success.errcode, "M_UNKNOWN_TOKEN");
    assert.equal(
      result.success.reason,
      "the bridge refused the sign-in (HTTP 400)"
    );
    assert.deepEqual(completion, [result.success]);
    assert.equal(
      JSON.stringify(result.success).includes("bridge text stays private"),
      false
    );
  }
  assert.equal(
    eventText(h.events).includes("bridge text stays private"),
    false
  );
});

for (const field of ["step_id", "complete"] as const) {
  test(`a bridge next step that repeats a cookie in ${field} is refused`, async () => {
    bridge.reset();
    bridge.answer((request) => ({
      body:
        field === "complete"
          ? {
              type: "complete",
              complete: { user_login_id: request.body.session },
            }
          : { type: "m.login.password", step_id: request.body.session },
      status: 200,
    }));
    const completion: unknown[] = [];
    const h = setup({
      onCall: ({ functionId, payload }) => {
        if (functionId === handOverOnDone.id) {
          completion.push(payload);
        }
      },
    });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* registered();
        const started = yield* call(handOverStart, input());
        const tab = h.browser.tabs.get(started.tab);
        assert.ok(tab);
        yield* personSignsIn(tab);
        return yield* until(
          "the malformed bridge answer",
          call(handOverStatus, { id: started.id }),
          (seen) =>
            seen.state === "refused" &&
            completion.length > 0 &&
            h.events.some((event) =>
              JSON.stringify(event).includes(handOverOnDone.id)
            )
        );
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const [request] = bridge.requests;
    assert.ok(request);
    const { session: cookieValue } = request.body;
    assert.ok(cookieValue !== undefined && cookieValue !== "");
    if (result._tag === "Success") {
      assert.equal(result.success.reason, "the bridge's answer was not a step");
      assert.equal(result.success.next, undefined);
      assert.equal(JSON.stringify(result.success).includes(cookieValue), false);
      assert.deepEqual(completion, [result.success]);
    }
    assert.equal(eventText(h.events).includes(cookieValue), false);
    assert.equal(h.browser.opened.open, 0);
  });
}

test("a next step with an invalid step_id is refused with a fixed reason", async () => {
  const invalidStepId = "step id with spaces";
  bridge.reset();
  bridge.answer(() => ({
    body: {
      type: "m.login.password",
      step_id: invalidStepId,
      user_login_id: "@ada:example.org",
    },
    status: 200,
  }));
  const completion: unknown[] = [];
  const h = setup({
    onCall: ({ functionId, payload }) => {
      if (functionId === handOverOnDone.id) {
        completion.push(payload);
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* registered();
      const started = yield* call(handOverStart, input());
      const tab = h.browser.tabs.get(started.tab);
      assert.ok(tab);
      yield* personSignsIn(tab);
      return yield* until(
        "the invalid next step and completion event",
        call(handOverStatus, { id: started.id }),
        (seen) =>
          seen.state === "refused" &&
          completion.length > 0 &&
          h.events.some((event) =>
            JSON.stringify(event).includes(handOverOnDone.id)
          )
      );
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.equal(result.success.reason, "the bridge's answer was not a step");
    assert.equal(result.success.next, undefined);
    assert.equal(JSON.stringify(result.success).includes(invalidStepId), false);
    assert.deepEqual(completion, [result.success]);
  }
  assert.equal(eventText(h.events).includes(invalidStepId), false);
});
