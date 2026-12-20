import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Layer, ManagedRuntime, Schema, Tracer } from "effect";
import { call, eventText, serve } from "iii-effect";
import { chatsGet, describeProfile, describeSend } from "messages/contracts";
import { hubWith } from "messages/testing";
import { onTestFinished, test } from "vitest";

import { accounts, step } from "../../src/contracts.ts";
import { functions } from "../../src/functions.ts";
import { Machine } from "../../src/machine.ts";
import { settings } from "../../src/settings.ts";
import { GROUP } from "../homeserver.ts";
import { BRIDGE_SECRET, secrets, world } from "../world.ts";
import { signalBridge } from "./signal-bridge.ts";

// mautrix-signal v0.2612.0 login.go:231-236, handlesignal.go:977-984.
// The ACI may be the only name when the phone links. The profile arrives later.
const id = "aaaaaaaa-0000-4000-8000-111111111111";
const other = "bbbbbbbb-0000-4000-8000-222222222222";
const service = "messages-bridges-signal";
const chat = `bridges:${GROUP}`;

const linked = async () => {
  const bridge = signalBridge(BRIDGE_SECRET);
  const w = await world({ secondBridge: bridge.handle });
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const advance = async (input: typeof step.input.Type) =>
    await Effect.runPromise(
      call(step, input).pipe(
        Effect.provide(w.layer("connect")),
        Effect.provideService(Tracer.Tracer, tracer)
      )
    );
  const link = async (account: string, login: string) => {
    const first = await advance({ account, service });
    assert.ok("show" in first && first.show === "qr");
    bridge.next.push({ id: login, name: login, profile: {} });
    const answer = await advance({
      account,
      service,
      sign_in_id: first.sign_in_id,
    });
    assert.ok("done" in answer);
    return answer.done;
  };
  const done = await link("home", id);
  w.hs.setPortal(GROUP, "signal", id);
  const self = async () => {
    const listed = await Effect.runPromise(
      call(accounts, {}).pipe(
        Effect.provide(w.layer("messages")),
        Effect.provideService(Tracer.Tracer, tracer)
      )
    );
    return listed.accounts.find((each) => each.id === `signal:${id}`)?.self;
  };
  return { bridge, done, link, self, spans, w };
};

test("a Signal login without a phone or profile has a neutral name in Connect", async () => {
  const { done } = await linked();
  assert.deepEqual(done, { id, name: "Signal account" });
});

test("Signal self follows the profile without using UUIDs as names or recording them in telemetry", async () => {
  const { bridge, self, spans, w } = await linked();
  const before = await self();
  assert.equal(before?.name, "Signal account");
  bridge.logins.set(id, {
    id,
    name: other.toUpperCase(),
    profile: { name: "Example" },
  });
  const after = await self();
  assert.equal(after?.name, "Example");
  bridge.logins.set(id, { id, name: id, profile: { name: other } });
  const reset = await self();
  assert.equal(reset?.name, "Signal account");
  assert.ok(w.events.length > 0 && spans.length > 0);
  const recorded = JSON.stringify(
    spans.map((span) => ({
      name: span.name,
      attributes: [...span.attributes],
      events: span.events.map(([name, , attributes]) => ({ name, attributes })),
    }))
  );
  for (const uuid of [id, other]) {
    assert.ok(!recorded.toLowerCase().includes(uuid));
    assert.ok(!eventText(w.events).toLowerCase().includes(uuid));
  }
});

test("Signal approvals distinguish two unnamed senders without UUIDs and stay bound to the approved account", async () => {
  const { link, w } = await linked();
  await link("work", other);
  const hub = hubWith(w.state, "bridges");
  const messages = ManagedRuntime.make(
    serve(...functions, secrets).pipe(
      Layer.provide(Layer.succeed(Machine, w.machine)),
      Layer.provide(
        settings.of(
          Schema.decodeUnknownSync(settings.schema)({ events: false })
        )
      ),
      Layer.provideMerge(hub.layer)
    )
  );
  onTestFinished(async () => {
    await messages.dispose();
  });
  const approval = async () => {
    const { shown } = await messages.runPromise(call(chatsGet, { chat }));
    const input = { ...shown, chat, text: "fixture" };
    const { summary } = await messages.runPromise(
      call(describeSend, { arguments: input })
    );
    return { input, summary };
  };
  const first = await approval();
  const profile = await messages.runPromise(
    call(describeProfile, {
      arguments: {
        account: `bridges:signal:${id}`,
        network: "Signal",
        from: first.input.from,
        name: "Example",
      },
    })
  );
  assert.ok(!first.summary.includes(id), first.summary);
  assert.ok(!profile.summary.includes(id), profile.summary);
  assert.match(first.summary, /from Signal account/u);
  await messages.runPromise(hub.approvedSend(first.input));
  w.hs.setPortal(GROUP, "signal", other);
  const second = await approval();
  assert.notEqual(first.summary, second.summary);
  assert.ok(!second.summary.includes(other));
  const failure = await messages.runPromise(
    Effect.flip(hub.approvedSend(first.input))
  );
  assert.ok(failure._tag === "NotWhatWasShown" && failure.field === "from");
  assert.equal(
    w.hs.recorded.filter(({ path }) => path.includes("/send/")).length,
    1
  );
});
