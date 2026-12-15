// The approval gate and web-sessions on a scratch engine. Web-sessions answers
// guest reads separately and refuses an approved write with a spent nonce.
//   node --import ../../scripts/engine-check.ts --env-file=../../.env live/stand-ins.ts
//   (before live/prove.ts, which says the rest)
import { Effect, Layer, Schema } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import {
  CONTRACT,
  json,
  listAccounts,
  NotAllowed,
  register,
} from "web-sessions/contracts";

import { enrol, withdraw } from "../src/contracts.ts";
import { lesson } from "../tests/support.ts";
import { allow, seen } from "./proof-contracts.ts";

const LESSON = "/tn-api/api/Lessons/800001";

/** The stand-in's lesson, its enrolment open from a minute ago for an hour. */
const openLesson = () =>
  lesson({
    enrollmentFrom: new Date(Date.now() - 60_000).toISOString(),
    enrollmentUntil: new Date(Date.now() + 3_600_000).toISOString(),
  });

const guestReads: string[] = [];

const gate = new GateStandIn();

/** What web-sessions was handed, and whether the member holds the place. */
const handed: { method: string; path: string; approved: boolean }[] = [];
const spent = new Set<string>();
let enrolled = false;

const webSessions = [
  implement(json, (input) =>
    Effect.gen(function* answering() {
      if (input.guest === true) {
        guestReads.push(`${input.method} ${input.path}`);
        return {
          account: "_guest",
          body: input.path === LESSON ? openLesson() : {},
          status: 200,
        };
      }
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
  implement(register, (site) =>
    Effect.succeed({ contract: CONTRACT, site: site.id })
  ),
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
      guest_reads: [...guestReads],
    }))
  ),
];

runMain(
  serve(gate.consume, ...webSessions, ...proof).pipe(
    Layer.provide(
      layer({
        description:
          "Stands in for the gate and web-sessions in the asvz proof.",
        name: "asvz-proof",
        version: "0.0.0",
      })
    )
  )
);
