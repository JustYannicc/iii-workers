// The proof of asvz's approved writes on a scratch engine (`pnpm engine`), against the stand-ins
// of live/stand-ins.ts and the worker of live/worker.ts, both running on it first:
//
//   node --import ../../scripts/engine-check.ts --env-file=../../.env live/stand-ins.ts &
//   ASVZ_EGRESS_ROUTE=home node --import ../../scripts/engine-check.ts \
//     --env-file=../../.env live/worker.ts &
//   node --import ../../scripts/engine-check.ts --env-file=../../.env live/prove.ts
//
// It calls as the agent harness releasing a held call, which is how a person's approval comes:
// an enrolment with no allow, then with the person's allow of exactly it, then the same call
// again, then a withdrawal with its allow. After each it reads what the route's proxy and
// web-sessions were handed. Every value is the stand-in's own; nothing reaches ASVZ.
import { Effect, Result } from "effect";
import { call, layer } from "iii-effect";

import { enrol, withdraw } from "../src/contracts.ts";
import { FACTS, WITHDRAWAL } from "../tests/support.ts";
import { allow, seen } from "./proof-contracts.ts";

const SESSION = "proof-session";
const fromHarness = { metadata: { __harness_session: SESSION } };

const failures: string[] = [];
const verdict = (name: string, holds: boolean, detail: string) => {
  console.log(`${holds ? "PASS" : "FAIL"} ${name}`);
  if (!holds) {
    failures.push(name);
    console.log(detail);
  }
};

const tagOf = (result: Result.Result<unknown, { readonly _tag: string }>) =>
  Result.isFailure(result) ? result.failure._tag : "Success";

const enrolments = (handed: (typeof seen.output.Type)["handed"]) =>
  handed.filter((one) => one.path.endsWith("/Enrollment"));

const proof = Effect.gen(function* proving() {
  // The first call names this connection `harness` for the calls after it.
  const before = yield* call(seen, {});

  const unasked = yield* Effect.result(call(enrol, FACTS, fromHarness));
  const afterUnasked = yield* call(seen, {});
  verdict(
    "(a) an enrolment with no allow is refused, and nothing is sent anywhere",
    tagOf(unasked) === "NeedsPersonApproval" &&
      afterUnasked.handed.length === before.handed.length &&
      afterUnasked.via_proxy.length === before.via_proxy.length,
    JSON.stringify({ afterUnasked, unasked }, null, 1)
  );

  yield* call(allow, {
    arguments: FACTS,
    function_id: enrol.id,
    session: SESSION,
  });
  const allowed = yield* Effect.result(call(enrol, FACTS, fromHarness));
  const afterAllowed = yield* call(seen, {});
  const posted = enrolments(afterAllowed.handed);
  verdict(
    "(b) with the person's allow of exactly it: one approved POST of the lesson they approved, the lesson read through the route's proxy",
    tagOf(allowed) === "Success" &&
      posted.length === 1 &&
      posted[0]?.method === "POST" &&
      posted[0].approved &&
      posted[0].path === "/tn-api/api/Lessons/800001/Enrollment" &&
      afterAllowed.via_proxy.every(
        (line) =>
          line.startsWith("GET http://127.0.0.1:") &&
          line.endsWith("/tn-api/api/Lessons/800001")
      ) &&
      afterAllowed.via_proxy.length === 1 &&
      afterAllowed.receipts === 0,
    JSON.stringify({ afterAllowed, allowed }, null, 1)
  );

  const again = yield* Effect.result(call(enrol, FACTS, fromHarness));
  const afterAgain = yield* call(seen, {});
  verdict(
    "(c) the same enrolment again: the allow is spent, refused, nothing more sent",
    tagOf(again) === "NeedsPersonApproval" &&
      afterAgain.handed.length === afterAllowed.handed.length &&
      afterAgain.via_proxy.length === afterAllowed.via_proxy.length,
    JSON.stringify({ afterAgain, again }, null, 1)
  );

  yield* call(allow, {
    arguments: WITHDRAWAL,
    function_id: withdraw.id,
    session: SESSION,
  });
  const withdrawn = yield* Effect.result(
    call(withdraw, WITHDRAWAL, fromHarness)
  );
  const afterWithdrawn = yield* call(seen, {});
  const deleted = enrolments(afterWithdrawn.handed).filter(
    (one) => one.method === "DELETE"
  );
  verdict(
    "(d) a withdrawal with the person's allow: one approved DELETE of the same lesson",
    tagOf(withdrawn) === "Success" &&
      deleted.length === 1 &&
      deleted.every((one) => one.approved) &&
      deleted[0]?.path === "/tn-api/api/Lessons/800001/Enrollment",
    JSON.stringify({ afterWithdrawn, withdrawn }, null, 1)
  );
});

await Effect.runPromise(
  proof.pipe(
    Effect.provide(
      layer({ description: "asvz proof", name: "harness", version: "0.0.0" })
    ),
    Effect.scoped,
    Effect.orDie
  )
);
console.log(failures.length === 0 ? "ALL PASS" : `${failures.length} FAILED`);
process.exit(failures.length === 0 ? 0 : 1);
