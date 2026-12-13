// What the proof on a scratch engine stands in for, in one process: the tailscale worker's egress
// route, whose proxy on loopback answers as ASVZ would (a lesson); approval-gate with receipts
// (person-approval's GateStandIn); and web-sessions, which records each JSON call it is handed and
// sends an approved write once, refusing a nonce already spent. Two functions of the proof's own
// let the prover allow a call as a person would and read what each side saw. Nothing reaches ASVZ.
//
//   node --import ../../scripts/engine-check.ts --env-file=../../.env live/stand-ins.ts
//   (before live/prove.ts, which says the rest)
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Schema } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import {
  json,
  listAccounts,
  NotAllowed,
  register,
} from "web-sessions/contracts";

import { enrol, withdraw } from "../src/contracts.ts";
import { egressStatus, egressVerify } from "../src/egress.ts";
import { lesson } from "../tests/support.ts";
import { allow, seen } from "./proof-contracts.ts";

const LESSON = "/tn-api/api/Lessons/800001";

/** The stand-in's lesson, its enrolment open from a minute ago for an hour. */
const openLesson = () =>
  lesson({
    enrollmentFrom: new Date(Date.now() - 60_000).toISOString(),
    enrollmentUntil: new Date(Date.now() + 3_600_000).toISOString(),
  });

/** Each request line the exit node's proxy was handed: an absolute address, or it went direct. */
const viaProxy: string[] = [];
const exitNode = createServer((request, response) => {
  viaProxy.push(`${request.method} ${request.url}`);
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify(request.url?.endsWith(LESSON) === true ? openLesson() : {})
  );
});
exitNode.listen(0, "127.0.0.1");
await once(exitNode, "listening");
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  exitNode.address()
);
const proxy = `http://127.0.0.1:${port}`;

const gate = new GateStandIn();

/** What web-sessions was handed, and whether the member holds the place. */
const handed: { method: string; path: string; approved: boolean }[] = [];
const spent = new Set<string>();
let enrolled = false;

const webSessions = [
  implement(json, (input) =>
    Effect.gen(function* answering() {
      handed.push({
        approved: input.approved !== undefined,
        method: input.method,
        path: input.path,
      });
      if (input.nonce !== undefined) {
        if (spent.has(input.nonce)) {
          return yield* new NotAllowed({
            reason: "this approval was sent already",
            site: input.site,
          });
        }
        spent.add(input.nonce);
      }
      if (input.method === "POST") {
        enrolled = true;
      }
      if (input.method === "DELETE") {
        enrolled = false;
      }
      const mine = input.path.endsWith("/MyEnrollment");
      return mine && !enrolled
        ? { account: "personal", body: null, status: 404 }
        : {
            account: "personal",
            body: mine ? { data: { lessonId: 800_001, status: 4 } } : {},
            status: 200,
          };
    })
  ),
  implement(listAccounts, () =>
    Effect.succeed({
      accounts: [
        { account: "personal", site: "asvz", state: "connected" as const },
      ],
    })
  ),
  implement(register, (site) => Effect.succeed({ contract: 2, site: site.id })),
];

const route = [
  implement(egressStatus, () =>
    Effect.succeed({ proxy, reason: null, up: true })
  ),
  implement(egressVerify, () => Effect.succeed({ ok: true, reason: null })),
];

const proof = [
  implement(allow, (input) =>
    Effect.sync(() => {
      if (input.function_id === enrol.id) {
        gate.allow(
          enrol,
          Schema.decodeUnknownSync(enrol.input)(input.arguments),
          input.session
        );
      } else {
        gate.allow(
          withdraw,
          Schema.decodeUnknownSync(withdraw.input)(input.arguments),
          input.session
        );
      }
      return { receipts: gate.size };
    })
  ),
  implement(seen, () =>
    Effect.sync(() => ({
      handed: [...handed],
      receipts: gate.size,
      via_proxy: [...viaProxy],
    }))
  ),
];

runMain(
  serve(gate.consume, ...webSessions, ...route, ...proof).pipe(
    Layer.provide(
      layer({
        description:
          "Stands in for the route, the gate and web-sessions in the asvz proof.",
        name: "asvz-proof",
        version: "0.0.0",
      })
    )
  )
);
