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
            "gateway.socket-error",
          ]),
          gateway: Schema.Struct({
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
    ["four", "client-gone"],
    ["running", "3/1"],
    ["queued", "8/5"],
    ["after-http", "10/7"],
    ["http", "socket client-gone"],
    ["r-recovered", "9/6"],
    ["r-quota", "socket client-gone"],
    ["r1", "2/1"],
    ["r3", "13/2"],
    ["r2", "socket client-gone"],
    ["after", "6/3"],
    ["http-first", "socket client-gone"],
    ["A", "23/7"],
    ["http-1", "socket client-gone"],
    ["http-2", "socket client-gone total 5"],
    ["http-1", "socket upstream-failed"],
    ["http-2", "socket upstream-failed total 5"],
    ["total-only", "client-gone total 30"],
    ["zero-only", "completed total 0"],
    ["collision", "13/4"],
    ["collision-next", "0/0"],
    ["b", "12/3"],
    ["a", "23/7"],
    ["native-zero", "0/0"],
    ["native", "7/0"],
    ["next", "20/5"],
    ["left", "5/2"],
    ["right", "9/4"],
    ["unopened", "3/1"],
    ["running", "11/2"],
    ["after-warmup", "42/2"],
    ["active", "17/4"],
    ["first", "completed"],
    ["automatic", "98/2"],
    ["explicit", "42/2"],
    ["r-quota", "socket upstream-failed"],
  ] as const;
  const preparations = [
    "linked",
    "resp_prewarm_1",
    "resp_prewarm_f79fdc80-01c7-4fb4-b58e-475ddf59331a",
  ];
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
    ...preparations.map((id) => `preparation ${key(id)} 0/0`),
    ...errors.map((error) => `error ${error}`),
    "handshake 429 upstream-failed",
  ];
  const verify = (logs: readonly string[], box: string) => {
    // The box can occur only on a recorded turn, handshake or preparation.
    assert.equal(
      logs.join("\n").split(box).length - 1,
      turns.length + 1 + preparations.length
    );
    const events = logs.flatMap((line) => Option.toArray(readEvent(line)));
    const actual = events.map(({ body: { action, gateway } }) => {
      if (action === "gateway.socket-error") {
        const error = gateway.socketError;
        assert.ok(error);
        return `error ${error.attribution} ${error.status}`;
      }
      const preparation = action === "gateway.preparation";
      const facts = preparation ? gateway.preparation : gateway.turn;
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
      const expectedAttribution = preparation ? "prewarm" : "unknown";
      assert.equal(
        facts.requestAttribution,
        explicit ? "client-event" : expectedAttribution
      );
      const prefix = preparation ? "preparation" : "turn";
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
