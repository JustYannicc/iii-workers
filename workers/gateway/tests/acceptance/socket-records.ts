import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

import { SocketError, Turn } from "../../src/turn-contract.ts";

const readEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      body: Schema.fromJsonString(
        Schema.Struct({
          action: Schema.Literals([
            "gateway::turn",
            "gateway.preparation",
            "gateway.response",
            "gateway.socket-error",
          ]),
          gateway: Schema.Struct({
            response: Schema.optionalKey(Turn),
            turn: Schema.optionalKey(Turn),
            preparation: Schema.optionalKey(Turn),
            socketError: Schema.optionalKey(SocketError),
          }),
        })
      ),
    })
  )
);

const key = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);

export const socketRecords = (privateId: string) => {
  const turns = [
    [privateId, "30/4"],
    ["two", "12/7"],
    ["three", "19/8"],
    ["running", "3/1"],
    ["queued", "8/5"],
    ["after-http", "10/7"],
    ["r-recovered", "9/6"],
    ["r1", "2/1"],
    ["r3", "13/2"],
    ["after", "6/3"],
    ["A", "23/7"],
    ["http-2", "socket client-gone total 5"],
    ["total-only", "client-gone total 30"],
    ["zero-only", "completed total 0"],
    ["collision", "13/4"],
    ["b", "12/3"],
    ["a", "23/7"],
    ["next", "20/5"],
    ["left", "5/2"],
    ["right", "9/4"],
    ["unopened", "3/1"],
    ["before-warmup", "11/2"],
    ["after-warmup", "42/2"],
    ["active", "17/4"],
    ["automatic", "98/2"],
    ["explicit", "42/2"],
    ["measured-stop", "socket interrupted total 17"],
  ] as const;
  const responses = [
    ["four", "client-gone"],
    ["http", "socket client-gone"],
    ["r-quota", "socket client-gone"],
    ["r2", "socket client-gone"],
    ["http-first", "socket client-gone"],
    ["http-1", "socket client-gone"],
    ["collision-next", "0/0"],
    ["absent", "completed"],
    ["first", "completed"],
    ["quota-close", "socket upstream-failed"],
    ["unknown-stop", "socket interrupted"],
  ] as const;
  const preparations = [
    ["linked", "0/0"],
    ["resp_prewarm_1", "0/0"],
    ["resp_prewarm_f79fdc80-01c7-4fb4-b58e-475ddf59331a", "0/0"],
    ["native-zero", "0/0"],
    ["native", "7/0"],
  ] as const;
  const errors = [
    "unattributed 400",
    "unattributed 400",
    "unattributed 400",
    "unattributed 400",
    "unattributed 400",
    "client-event 400",
    "client-event 409",
    "unattributed 400",
    "unattributed 429",
  ];
  const expected = [
    ...turns.map(([id, result]) => `turn ${key(id)} ${result}`),
    ...preparations.map(([id, result]) => `preparation ${key(id)} ${result}`),
    ...responses.map(([id, result]) => `response ${key(id)} ${result}`),
    ...errors.map((error) => `error ${error}`),
    "handshake 429 upstream-failed",
  ];
  const verify = (logs: readonly string[], box: string) => {
    // The box can occur only on a recorded turn, handshake or preparation.
    assert.equal(
      logs.join("\n").split(box).length - 1,
      turns.length + 1 + preparations.length + responses.length
    );
    const events = logs.flatMap((line) => Option.toArray(readEvent(line)));
    const actual = events.map(({ body: { action, gateway } }) => {
      if (action === "gateway.socket-error") {
        const error = gateway.socketError;
        assert.ok(error);
        return `error ${error.attribution} ${error.status}`;
      }
      const preparation = action === "gateway.preparation";
      const facts = gateway.preparation ?? gateway.response ?? gateway.turn;
      const prefix =
        action === "gateway::turn" ? "turn" : action.slice("gateway.".length);
      assert.ok(facts);
      assert.equal(facts.transport, "websocket");
      assert.equal(facts.websocket, true);
      assert.equal(facts.priority, "low");
      assert.equal(facts.box, box);
      if (facts.responseKey === undefined) {
        assert.equal(facts.closedBy, undefined);
        assert.equal(facts.tokens, undefined);
        return `handshake ${facts.status} ${facts.outcome}`;
      }
      assert.equal(facts.status, 101);
      const explicit =
        facts.responseKey === key("a") || facts.responseKey === key("linked");
      assert.equal(facts.usageUnknown, facts.tokens ? undefined : true);
      const expectedAttribution =
        new Map([
          [key("native"), "preparation"],
          [key("native-zero"), "preparation"],
          [key("collision-next"), "ambiguous"],
        ]).get(facts.responseKey) ?? (preparation ? "prewarm" : "unknown");
      assert.equal(
        facts.requestAttribution,
        explicit ? "client-event" : expectedAttribution
      );

      const closed = facts.closedBy === "socket" ? "socket " : "";
      if (facts.tokens === undefined || facts.tokens.total !== undefined) {
        assert.equal(facts.model, undefined);
        const usage =
          facts.tokens === undefined ? "" : ` total ${facts.tokens.total}`;
        if (facts.tokens !== undefined) {
          assert.deepEqual(facts.tokens, { total: facts.tokens.total });
        }
        return `${prefix} ${facts.responseKey} ${closed}${facts.outcome}${usage}`;
      }
      assert.equal(facts.closedBy, undefined);
      assert.equal(facts.outcome, "completed");
      assert.equal(facts.model, "test-model");
      return `${prefix} ${facts.responseKey} ${facts.tokens.input}/${facts.tokens.output}`;
    });
    assert.deepEqual(actual.toSorted(), expected.toSorted());
  };
  return { turnCount: turns.length + 1, verify };
};
