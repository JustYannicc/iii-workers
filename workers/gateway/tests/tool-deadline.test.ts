import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";

import { AccessVerificationError } from "access/client";
import { beforeEach, onTestFinished, test, vi } from "vitest";

import { accessRoute } from "../src/team/identity.ts";
import { toolIntake } from "../src/team/tool-intake.ts";
import { teamDoor } from "../src/team/transport.ts";

type Accept = NonNullable<Parameters<typeof accessRoute>[3]>;

const unexpected = async (): Promise<never> =>
  await Promise.reject(new Error("Unexpected route"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  return () => {
    vi.useRealTimers();
  };
});

// Emit a request directly on the listener. The streams never connect or listen.
const upload = (accept: Accept, path = "/access/v1/tools") => {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = "POST";
  req.url = path;
  req.headers = { "content-type": "application/json", "x-api-key": "fixture" };
  const res = new ServerResponse(req);
  const admit = Promise.withResolvers<undefined>();
  const routed = Promise.withResolvers<undefined>();
  const door = teamDoor({
    access: async (incoming, outgoing) => {
      await admit.promise;
      await accessRoute(incoming, outgoing, 41_001, accept);
      routed.resolve(undefined);
    },
    authorize: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 60_000,
  });
  onTestFinished(() => {
    door.close();
    socket.destroy();
  });
  door.server.emit("request", req, res);
  const finish = (body = "[]") => {
    req.push(Buffer.from(body));
    req.complete = true;
    req.push(null);
  };
  const cleaned = () => {
    assert.equal(vi.getTimerCount(), 0);
    for (const name of ["data", "aborted", "error", "end", "close"]) {
      assert.equal(req.listenerCount(name), 0, name);
    }
    assert.equal(res.listenerCount("close"), 0);
    assert.equal(res.listenerCount("finish"), 0);
  };
  return {
    req,
    res,
    finish,
    admit: () => {
      admit.resolve(undefined);
    },
    routed: routed.promise,
    cleaned,
  };
};

test("listener delay, body and counting share five seconds", async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const counted = Promise.withResolvers<boolean>();
  const call = upload(async (_key, _body, signal) => {
    entered.resolve(signal);
    return await counted.promise;
  });
  vi.advanceTimersByTime(2000);
  call.admit();
  await setImmediate();
  call.req.push(Buffer.from("["));
  vi.advanceTimersByTime(2500);
  call.finish("]");
  const signal = await entered.promise;
  vi.advanceTimersByTime(499);
  assert.equal(signal.aborted, false);
  assert.equal(call.res.writableEnded, false);
  vi.advanceTimersByTime(1);
  await setImmediate();
  assert.equal(signal.aborted, true);
  assert.equal(call.res.statusCode, 503);
  assert.equal(call.res.writableEnded, true);
  await call.routed;
  call.cleaned();
  counted.resolve(true);
  await setImmediate();
  assert.equal(call.res.statusCode, 503);
});

test.each(["before route", "partial body"])(
  "expiry during %s never admits a later body",
  async (stage) => {
    let calls = 0;
    const call = upload(async () => {
      calls += 1;
      return await Promise.resolve(true);
    });
    if (stage === "partial body") {
      call.admit();
      await setImmediate();
      assert.equal(call.req.listenerCount("data"), 1);
    }
    call.req.push(Buffer.from("["));
    vi.advanceTimersByTime(5000);
    await setImmediate();
    assert.equal(call.res.writableEnded, true);
    assert.equal(call.res.statusCode, 503);
    call.cleaned();
    call.admit();
    call.finish("]");
    await call.routed;
    assert.equal(calls, 0);
    assert.equal(call.res.statusCode, 503);
    call.cleaned();
  }
);

test.each(["aborted", "close"])(
  "a client %s cancels the reader without replying",
  async (event) => {
    const call = upload(unexpected);
    call.admit();
    await setImmediate();
    assert.equal(call.req.listenerCount("data"), 1);
    if (event === "aborted") {
      call.req.emit("aborted");
    } else {
      call.res.emit("close");
    }
    await call.routed;
    call.cleaned();
    vi.advanceTimersByTime(5000);
    assert.equal(call.res.headersSent, false);
  }
);

test.each([
  ["[]", 204],
  ["[", 400],
] as const)(
  "a timely %s body finishes and clears the timer",
  async (body, status) => {
    const call = upload(async () => await Promise.resolve(true));
    vi.advanceTimersByTime(4999);
    call.admit();
    call.finish(body);
    await call.routed;
    call.cleaned();
    assert.equal(call.res.statusCode, status);
    vi.advanceTimersByTime(5000);
    assert.equal(call.res.statusCode, status);
  }
);

test("the upload deadline leaves other access paths alone", async () => {
  const call = upload(unexpected, "/access/v1/other");
  vi.advanceTimersByTime(6000);
  assert.equal(call.res.headersSent, false);
  call.admit();
  await call.routed;
  assert.equal(call.res.statusCode, 404);
  call.cleaned();
});

test("the request expires while the claim still awaits a definite answer", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<never>();
  const settled = Promise.withResolvers<undefined>();
  const events: string[] = [];
  const call = upload(
    toolIntake(
      {
        consumeTools: async (_key, signal) => {
          assert.ok(signal);
          started.resolve(signal);
          return await answer.promise;
        },
      },
      unexpected,
      {
        hold: () => ({
          invalidate: () => events.push("lost"),
          release: () => {
            events.push("released");
            settled.resolve(undefined);
          },
        }),
      }
    )
  );
  vi.advanceTimersByTime(4900);
  call.admit();
  call.finish();
  const claim = await started.promise;
  vi.advanceTimersByTime(100);
  await call.routed;
  assert.equal(call.res.statusCode, 503);
  assert.equal(claim.aborted, false);
  assert.deepEqual(events, []);
  answer.reject(new AccessVerificationError("denied"));
  await settled.promise;
  assert.deepEqual(events, ["released"]);
  assert.equal(call.res.statusCode, 503);
  call.cleaned();
});

// Simulate a busy event loop. The monotonic clock reaches the cutoff before
// the scheduled timeout gets to run, after a grant has already been consumed.
test.each(["claim", "count"])(
  "a late %s cannot beat the timer",
  async (stage) => {
    const events: string[] = [];
    // Register the completion first. Its microtasks run before the equally
    // due request timer, so cancellation alone would let this through.
    const late = Promise.withResolvers<undefined>();
    setTimeout(() => {
      late.resolve(undefined);
    }, 5000);
    const call = upload(
      toolIntake(
        {
          consumeTools: async () => {
            if (stage === "claim") {
              await late.promise;
            }
            return await Promise.resolve({
              caller: "member",
              credential: "unused",
              team: "",
              admin: false,
              expiresAt: 60_000,
              maxConcurrent: 1,
              entitlements: [],
            });
          },
        },
        async () => {
          events.push("count");
          await late.promise;
          return await Promise.resolve(true);
        },
        {
          hold: () => ({
            invalidate: () => events.push("lost"),
            release: () => events.push("released"),
          }),
        }
      )
    );
    vi.advanceTimersByTime(4500);
    call.admit();
    call.finish();
    await setImmediate();
    await vi.advanceTimersByTimeAsync(500);
    await call.routed;
    assert.equal(call.res.statusCode, 503);
    assert.deepEqual(
      events,
      stage === "claim" ? ["lost", "released"] : ["count", "lost", "released"]
    );
    call.cleaned();
  }
);

test("expiry during reservation releases without starting a claim", async () => {
  const events: string[] = [];
  const call = upload(
    toolIntake(
      {
        consumeTools: async () => {
          events.push("consume");
          return await unexpected();
        },
      },
      unexpected,
      {
        hold: () => {
          vi.advanceTimersByTime(1);
          return {
            invalidate: () => events.push("lost"),
            release: () => events.push("released"),
          };
        },
      }
    )
  );
  vi.advanceTimersByTime(4999);
  call.admit();
  call.finish();
  await call.routed;
  assert.equal(call.res.statusCode, 503);
  assert.deepEqual(events, ["released"]);
  call.cleaned();
});
