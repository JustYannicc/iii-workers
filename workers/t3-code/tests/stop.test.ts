// A person's Stop holds until T3 has it.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { cancelTurn, describeAgent } from "../src/chat/contracts.ts";
import { entryOf, messageFromChat, sessionOf } from "../src/chat/ids.ts";
import {
  answering,
  dispatched,
  listed,
  ready,
  run,
  statusIn,
  textsIn,
  thread3,
  worker,
} from "./bench.ts";
import { harness } from "./harness.ts";
import { standIn } from "./stand-in.ts";

const commands = (t3: Parameters<typeof dispatched>[0], type: string) =>
  dispatched(t3).filter((one) => JSON.stringify(one).includes(`"${type}"`));

const readRun = Schema.decodeUnknownSync(
  Schema.Struct({ runId: Schema.String })
);

/** The runs T3 was asked to stop, in order. */
const stopped = (t3: Parameters<typeof dispatched>[0]) =>
  commands(t3, "run.interrupt").map((sent) => readRun(sent).runId);

const turnOf = (stock: ReturnType<typeof harness>, session_id: string) => ({
  session_id,
  turn_id: stock.sessions.get(session_id)?.turn?.id ?? "",
});

test("a stop pressed before T3 shows the run stops it once it is there, and nothing that starts later", async () => {
  await run(
    Effect.gen(function* early() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Hello", 1);
        const mine = messageFromChat(entryId);
        yield* waitFor(
          "the message to be passed on",
          () => commands(t3, "message.dispatch").length === 1
        );
        const { cancelling } = yield* call(cancelTurn, turnOf(stock, "s_1"));
        assert.ok(cancelling);
        assert.equal(commands(t3, "run.interrupt").length, 0);
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        t3.sendTo(one.id, one.run("run-1", "running", mine));
        yield* waitFor(
          "the stop",
          () => commands(t3, "run.interrupt").length === 1
        );
        assert.partialDeepStrictEqual(commands(t3, "run.interrupt")[0], {
          holdQueue: true,
          runId: "run-1",
        });
        t3.sendTo(one.id, one.run("run-1", "interrupted", mine));
        yield* waitFor("its end", () => statusIn(stock, "s_1") === "cancelled");
        // Somebody goes on in T3.
        t3.sendTo(one.id, one.writes("web:2", "run-2", "Go on"));
        t3.sendTo(one.id, one.run("run-2", "running", "web:2"));
        t3.sendTo(one.id, one.says("a-2", "run-2", "Working"));
        yield* waitFor("the next run", () =>
          textsIn(stock, "s_1").includes("assistant: Working")
        );
        assert.equal(commands(t3, "run.interrupt").length, 1);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop reaches the run at work, and takes back the person's message that waits behind it", async () => {
  await run(
    Effect.gen(function* behind() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Mine", 1);
        const mine = messageFromChat(entryId);
        // Somebody in T3 was faster: this one waits behind theirs.
        one.run("run-1", "running", "web:1");
        one.writes("web:1", "run-1", "Theirs");
        one.says("a-1", "run-1", "Working");
        one.writes(mine, "run-2", "Mine");
        const queued = one.run("run-2", "queued", mine);
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        t3.sendTo(one.id, null, one.snapshot());
        t3.sendTo(one.id, queued);
        yield* waitFor("the other's run", () =>
          textsIn(stock, "s_1").includes("assistant: Working")
        );
        yield* call(cancelTurn, turnOf(stock, "s_1"));
        yield* waitFor("both", () => dispatched(t3).length === 3);
        assert.deepEqual(stopped(t3), ["run-1"]);
        assert.partialDeepStrictEqual(commands(t3, "queued-run.cancel"), [
          { runId: "run-2" },
        ]);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop pressed while T3 is away is carried out after it is back, and after a restart", async () => {
  await run(
    Effect.gen(function* away() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      let token = "good";
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => token,
      });
      const context = Effect.gen(function* pressing() {
        const services = yield* Effect.context<IIIWorker>();
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        token = "another";
        t3.drop();
        yield* waitFor(
          "T3 to be away",
          call(describeAgent, {}).pipe(
            Effect.map(({ state: now }) => now !== "ready"),
            Effect.orElseSucceed(() => false),
            Effect.provide(services)
          )
        );
        yield* call(cancelTurn, turnOf(stock, session));
      });
      yield* context.pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.equal(dispatched(t3).length, 0);
      assert.ok(
        textsIn(stock, session).some((text) =>
          text.includes("stopped as soon as T3 Code is back")
        )
      );
      token = "good";
      yield* waitFor(
        "the stop",
        () => commands(t3, "run.interrupt").length === 1
      ).pipe(Effect.provide(worker(t3.url, stock, state)));
    })
  );
});

test("a message T3 starts while it is taken back is stopped as a run, and not called unsent", async () => {
  await run(
    Effect.gen(function* started() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const usual = answering([one], () => null);
      const t3 = yield* standIn({
        answer: (asked) =>
          JSON.stringify(asked.payload).includes("queued-run.cancel")
            ? { fail: { _tag: "OrchestratorDispatchError" } }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Mine", 1);
        const mine = messageFromChat(entryId);
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        one.writes(mine, "run-2", "Mine");
        t3.sendTo(one.id, one.run("run-2", "queued", mine));
        yield* call(cancelTurn, turnOf(stock, "s_1"));
        yield* waitFor(
          "a try in vain",
          () => commands(t3, "queued-run.cancel").length === 1
        );
        t3.sendTo(one.id, one.run("run-2", "running", mine));
        yield* waitFor(
          "the stop",
          () => commands(t3, "run.interrupt").length === 1
        );
        assert.ok(
          !textsIn(stock, "s_1").some((text) => text.includes("not sent"))
        );
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop pressed without T3 stops what was sent before it, not what began later", async () => {
  await run(
    Effect.gen(function* blind() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const two = thread3("th-2");
      two.run("run-1", "running", "web:1");
      two.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const state = memoryState();
      const [first, second] = [sessionOf(one.id), sessionOf(two.id)];
      let token = "good";
      const t3 = yield* standIn({
        answer: answering([one, two], () => "run-1"),
        token: () => token,
      });
      yield* waitFor(
        "both turns",
        () =>
          statusIn(stock, first) === "running" &&
          statusIn(stock, second) === "running"
      ).pipe(Effect.provide(worker(t3.url, stock, state)));
      token = "another";
      const pressed = Date.now();
      // Started anew, the worker has not read T3 when Stop is pressed.
      yield* Effect.all([
        call(cancelTurn, turnOf(stock, first)),
        call(cancelTurn, turnOf(stock, second)),
      ]).pipe(Effect.provide(worker(t3.url, stock, state)));
      one.run("run-1", "running", "web:1", {
        requestedAt: new Date(pressed - 60_000).toISOString(),
      });
      two.run("run-1", "completed", "web:1", {
        requestedAt: new Date(pressed - 60_000).toISOString(),
      });
      two.writes("web:2", "run-2", "Something else");
      two.says("a-2", "run-2", "On it");
      two.run("run-2", "running", "web:2", {
        requestedAt: new Date(pressed + 60_000).toISOString(),
      });
      token = "good";
      yield* Effect.all([
        waitFor("the stop", () => commands(t3, "run.interrupt").length > 0),
        waitFor("the later run", () =>
          textsIn(stock, second).includes("assistant: On it")
        ),
      ]).pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.equal(commands(t3, "run.interrupt").length, 1);
      assert.partialDeepStrictEqual(commands(t3, "run.interrupt")[0], {
        threadId: one.id,
      });
    })
  );
});

test("the next message waits until the stop before it has reached T3", async () => {
  await run(
    Effect.gen(function* ordered() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const session = sessionOf(one.id);
      let isBroken = true;
      const usual = answering([one], () => "run-1");
      const t3 = yield* standIn({
        answer: (asked) =>
          isBroken && JSON.stringify(asked.payload).includes("run.interrupt")
            ? { breaks: "answer" }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        yield* call(cancelTurn, turnOf(stock, session));
        yield* stock.lapse(session);
        isBroken = false;
        yield* stock.write(session, "Do this instead", Date.now() + 1000);
        const sent = dispatched(t3).map((one3) => JSON.stringify(one3));
        const stop = sent.findLastIndex((text) =>
          text.includes("run.interrupt")
        );
        const message = sent.findIndex((text) =>
          text.includes("message.dispatch")
        );
        assert.ok(stop >= 1);
        assert.ok(message > stop);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop pressed while T3 restarts holds when T3 goes on by itself, at once or later", async () => {
  await run(
    Effect.gen(function* restarting() {
      const at = Date.now();
      const threads = ["at-once", "later"].map((id) => {
        const one = thread3(id);
        one.run("run-1", "running", "web:1");
        one.writes("web:1", "run-1", "Fix it");
        return one;
      });
      const [one, two] = threads;
      assert.ok(one !== undefined && two !== undefined);
      const stock = harness();
      let token = "good";
      const t3 = yield* standIn({
        answer: answering(threads, () => "run-1"),
        token: () => token,
      });
      const goesOn = (it: typeof one) => {
        it.writes("server:1", "run-2", "Continue where you left off");
        return it.run("run-2", "running", "server:1", {
          requestedAt: new Date(at + 60_000).toISOString(),
          restartContinuationOfRunId: "run-1",
        });
      };
      yield* Effect.gen(function* pressing() {
        const services = yield* Effect.context<IIIWorker>();
        const isReady = call(describeAgent, {}).pipe(
          Effect.map(({ state }) => state === "ready"),
          Effect.orElseSucceed(() => false),
          Effect.provide(services)
        );
        yield* waitFor("both turns", () =>
          threads.every(
            ({ id }) => statusIn(stock, sessionOf(id)) === "running"
          )
        );
        token = "another";
        t3.drop();
        yield* waitFor(
          "T3 to be away",
          isReady.pipe(Effect.map((now) => !now))
        );
        for (const { id } of threads) {
          yield* call(cancelTurn, turnOf(stock, sessionOf(id)));
        }
        for (const it of threads) {
          it.run("run-1", "failed", "web:1");
        }
        goesOn(one);
        token = "good";
        const stops = () =>
          commands(t3, "run.interrupt").map((sent) => JSON.stringify(sent));
        yield* waitFor("the first stop", () =>
          stops().some((sent) => sent.includes("at-once"))
        );
        yield* waitFor(
          "the second chat to end",
          () => statusIn(stock, sessionOf(two.id)) !== "running"
        );
        goesOn(two);
        t3.send({
          kind: "thread.updated",
          location: "active",
          sequence: 61,
          thread: { ...listed(two, "run-2"), title: "Goes on" },
        });
        yield* waitFor("the second stop", () =>
          stops().some((sent) => sent.includes("later"))
        );
        assert.ok(stops().every((sent) => sent.includes("run-2")));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop with T3 in view leaves a later message alone, however T3's clock runs", async () => {
  await run(
    Effect.gen(function* slow() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      one.says("a-1", "run-1", "Working");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* waitFor("the turn", () =>
          textsIn(stock, session).includes("assistant: Working")
        );
        yield* call(cancelTurn, turnOf(stock, session));
        // T3's clock is behind: by it, this came before the stop.
        t3.sendTo(one.id, one.writes("web:2", "run-2", "Next"));
        t3.sendTo(
          one.id,
          one.run("run-2", "running", "web:2", {
            requestedAt: new Date(Date.now() - 60_000).toISOString(),
          })
        );
        t3.sendTo(one.id, one.run("run-1", "interrupted", "web:1"));
        t3.sendTo(one.id, one.says("a-2", "run-2", "On it"));
        yield* waitFor("the next run", () =>
          textsIn(stock, session).includes("assistant: On it")
        );
        assert.deepEqual(stopped(t3), ["run-1"]);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

/** The agent works on run-1, and a message written in T3 waits behind it as run-2. */
const waiting = () => {
  const one = thread3("th-1");
  one.run("run-1", "running", "web:1");
  one.writes("web:1", "run-1", "Fix it");
  one.run("run-2", "queued", "web:2");
  one.writes("web:2", "run-2", "And this");
  return one;
};

test("a message T3 holds for a stop is left alone when a person sends it on", async () => {
  await run(
    Effect.gen(function* sentOn() {
      const one = waiting();
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        yield* call(cancelTurn, turnOf(stock, session));
        t3.sendTo(one.id, one.run("run-1", "interrupted", "web:1"));
        // Sent on so soon that iii never saw it held.
        t3.sendTo(one.id, one.run("run-2", "running", "web:2"));
        t3.sendTo(one.id, one.says("a-2", "run-2", "On it"));
        yield* waitFor("its answer", () =>
          textsIn(stock, session).includes("assistant: On it")
        );
        assert.deepEqual(stopped(t3), ["run-1"]);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a stop that waits for T3 to go on by itself leaves a held message alone, after a restart too", async () => {
  await run(
    Effect.gen(function* both() {
      const one = waiting();
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      let isBroken = true;
      const usual = answering([one], () => "run-1");
      const t3 = yield* standIn({
        answer: (asked) =>
          isBroken && JSON.stringify(asked.payload).includes("run.interrupt")
            ? { breaks: "answer" }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* stopping() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        yield* call(cancelTurn, turnOf(stock, session));
        // T3 goes down before it has the stop. Its restart ends the run and holds the message.
        const held = one.run("run-2", "queued", "web:2", { queueHeld: true });
        t3.sendTo(one.id, held);
        t3.sendTo(one.id, one.run("run-1", "failed", "web:1"));
        yield* waitFor(
          "the turn's end",
          () => statusIn(stock, session) === "failed"
        );
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      const before = commands(t3, "run.interrupt").length;
      isBroken = false;
      // The person sends the message on, and T3 goes on with the old run after it.
      one.run("run-2", "running", "web:2");
      one.says("a-2", "run-2", "On it");
      yield* Effect.gen(function* again() {
        yield* waitFor("the message's answer", () =>
          textsIn(stock, session).includes("assistant: On it")
        );
        assert.equal(commands(t3, "run.interrupt").length, before);
        t3.sendTo(one.id, one.run("run-2", "completed", "web:2"));
        t3.sendTo(
          one.id,
          one.run("run-3", "running", "server:1", {
            restartContinuationOfRunId: "run-1",
          })
        );
        yield* waitFor(
          "the stop",
          () => commands(t3, "run.interrupt").length > before
        );
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.deepEqual(stopped(t3).slice(before), ["run-3"]);
    })
  );
});

test("only a message a person wrote is said to be unsent, whatever T3 names so", async () => {
  await run(
    Effect.gen(function* forged() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Go");
      one.says("a-1", "run-1", "On it");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor("the chat", () =>
          textsIn(stock, session).includes("assistant: On it")
        );
        yield* call(cancelTurn, turnOf(stock, session));
        yield* waitFor("the stop", () => stopped(t3).length === 1);
        const before = textsIn(stock, session).length;
        for (let at = 0; at < 50; at += 1) {
          one.run(`odd-${at}`, "queued", messageFromChat(`e_${at}`), {
            restartContinuationOfRunId: "run-1",
          });
        }
        t3.sendTo(one.id, null, one.snapshot());
        yield* waitFor(
          "all to be taken back",
          () => commands(t3, "queued-run.cancel").length === 50
        );
        t3.sendTo(one.id, one.says("a-2", "run-1", "Still"));
        yield* waitFor("a later word", () =>
          textsIn(stock, session).includes("assistant: Still")
        );
        assert.equal(textsIn(stock, session).length, before + 1);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a line about an unsent message does not count as a message", async () => {
  await run(
    Effect.gen(function* chained() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Mine", 1);
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        one.run("run-0", "running", "web:0");
        t3.sendTo(one.id, null, one.snapshot());
        const unsent = () =>
          textsIn(stock, "s_1").filter((text) => text.includes("was not sent"));
        yield* call(cancelTurn, turnOf(stock, "s_1"));
        let named = entryId;
        for (let at = 1; at < 20; at += 1) {
          t3.sendTo(
            one.id,
            one.run(`run-${at}`, "queued", messageFromChat(named), {
              restartContinuationOfRunId: `run-${at - 1}`,
            })
          );
          yield* waitFor(
            `run ${at} to be taken back`,
            () => commands(t3, "queued-run.cancel").length === at
          );
          named = entryOf(named, "not-sent");
        }
        assert.equal(unsent().length, 1);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});
