// The proof of a LinkedIn account added through Connect and a change saved on the person's allow,
// on a real engine, against the stand-in only. Running against III_URL: the stock state, secrets,
// http, cron and browser workers, connect, web-sessions and this worker, and the stand-in on
// loopback (`live/stand-in.ts`). The worker runs with LINKEDIN_SITE_ORIGIN pointing at it and
// LINKEDIN_ALLOW_ENGINE_ADDRESS=1; web-sessions with WEB_SESSIONS_ALLOW_LOOPBACK=1 and
// WEB_SESSIONS_MANAGERS=connect,linkedin-proof (this proof passes a vault login, as Connect would).
// The site is `linkedin`, the worker's own name, so neither web-sessions nor Connect needs a pin.
//
//   LINKEDIN_SITE_ORIGIN=http://127.0.0.1:4731 III_HTTP_URL=<the http worker's address> \
//   III_URL=ws://127.0.0.1:<port> node live/prove.ts
//
// It adds the account in Connect as a person would (Connect's page, then a sign-in from the
// vault), previews a headline, and asks to save it from the harness: with no gate, with a gate but
// no allow, and with an allow for exactly the previewed headline, twice. Then it previews removing
// a role, the person allows it, the role is renamed on the page, and the save is asked for. The
// gate is `live/gate.ts`, a process of its own named approval-gate. Every value is the stand-in's
// own; nothing reaches LinkedIn.
import type { ChildProcess } from "node:child_process";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { Effect, Schema } from "effect";
import { call, layer } from "iii-effect";
import type { CallOptions } from "iii-effect";

import {
  previewRemoveExperience,
  previewSetHeadline,
  removeExperience,
  setHeadline,
} from "../src/contracts.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import {
  ACCOUNT,
  connectAccount,
  functionInfo,
  outcome,
  renameRole,
  standInState,
  until,
  verdict,
} from "./prove-steps.ts";

const long: CallOptions = { timeout: "180 seconds" };
const SESSION = "proof-session";
const fromHarness: CallOptions = {
  ...long,
  metadata: { __harness_session: SESSION },
};

const HEADLINE = {
  account: ACCOUNT,
  audience: PROFILE_AUDIENCE,
  headline: "Staff Engineer at Acme",
} as const;
const ROLE = {
  account: ACCOUNT,
  audience: PROFILE_AUDIENCE,
  id: "12",
  title: "Engineer",
} as const;
const INTRO = "/in/example-person-000/edit/intro/";

/** The gate stand-in, in a process of its own, once the engine lists its consume. */
const startGate = Effect.gen(function* starting() {
  const child = fork(fileURLToPath(new URL("gate.ts", import.meta.url)), {
    env: process.env,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => child.kill()));
  const listed = yield* until(
    call(functionInfo, { function_ids: ["approval::receipt::consume"] }).pipe(
      Effect.map(({ functions }) =>
        functions.find((f) => f.error === undefined)
      )
    ),
    120
  );
  if (listed === undefined) {
    return yield* Effect.die(new Error("the gate stand-in did not register"));
  }
  return child;
});

const Receipts = Schema.Struct({
  asked: Schema.Finite,
  receipts: Schema.Finite,
});

/** The person allows exactly this call, from the proof's session. */
const allow = (
  gate: ChildProcess,
  fn: string,
  input: typeof setHeadline.input.Type | typeof removeExperience.input.Type
) =>
  Effect.promise(async () => {
    const answered = once(gate, "message");
    gate.send({ allow: input, fn, session: SESSION });
    const answers: readonly unknown[] = await answered;
    return Schema.decodeUnknownSync(Receipts)(answers[0]);
  });

/** (c)–(e): a headline previewed, then saved only on the person's allow of exactly it, once. */
const headline = (gate: ChildProcess) =>
  Effect.gen(function* saving() {
    const held = yield* outcome(call(setHeadline, HEADLINE, fromHarness));
    const afterHeld = yield* standInState;
    verdict(
      "(d) linkedin::set-headline through the harness, a gate with receipts, no allow: refused, nothing sent",
      !held.ok &&
        held.failure._tag === "NeedsPersonApproval" &&
        afterHeld.writes.length === 0 &&
        afterHeld.profile.headline !== HEADLINE.headline,
      JSON.stringify({ held, stand_in: afterHeld }, null, 1)
    );

    const allowed = yield* allow(gate, setHeadline.id, HEADLINE);
    const first = yield* outcome(call(setHeadline, HEADLINE, fromHarness));
    const afterFirst = yield* standInState;
    const second = yield* outcome(call(setHeadline, HEADLINE, fromHarness));
    const afterSecond = yield* standInState;
    const [write] = afterSecond.writes;
    verdict(
      "(e) with the person's allow the headline reaches the stand-in exactly once, as approved",
      first.ok &&
        first.value.status === "saved" &&
        first.value.change.includes(PROFILE_AUDIENCE) &&
        afterFirst.writes.length === 1 &&
        write?.path === INTRO &&
        write.form.headline === HEADLINE.headline &&
        afterSecond.profile.headline === HEADLINE.headline &&
        !second.ok &&
        second.failure._tag === "NeedsPersonApproval" &&
        afterSecond.writes.length === 1,
      JSON.stringify(
        { first, gate: allowed, second, writes: afterSecond.writes },
        null,
        1
      )
    );
  });

/** (f): an allowed removal whose role was renamed on the page since the preview. */
const moved = (gate: ChildProcess) =>
  Effect.gen(function* changing() {
    const preview = yield* outcome(
      call(previewRemoveExperience, ROLE, fromHarness)
    );
    const allowed = yield* allow(gate, removeExperience.id, ROLE);
    const before = (yield* standInState).writes.length;
    yield* renameRole(ROLE.id, "Renamed elsewhere");
    const refused = yield* outcome(call(removeExperience, ROLE, fromHarness));
    const after = yield* standInState;
    yield* renameRole(ROLE.id, ROLE.title);
    verdict(
      "(f) an allowed removal whose role changed on the page after the preview is NotAsAgreed, nothing saved",
      preview.ok &&
        !refused.ok &&
        refused.failure._tag === "NotAsAgreed" &&
        after.writes.length === before &&
        after.profile.roles[ROLE.id] === "Renamed elsewhere",
      JSON.stringify(
        { gate: allowed, preview, refused, stand_in: after },
        null,
        1
      )
    );
  });

/**
 * As the agent harness releasing a held call of a session, which is what a person's approval comes
 * through: the engine names the caller, so this part connects as `harness`.
 */
const viaHarness = Effect.gen(function* harness() {
  yield* call(functionInfo, { function_ids: [setHeadline.id] });
  const preview = yield* outcome(
    call(previewSetHeadline, HEADLINE, fromHarness)
  );
  const afterPreview = yield* standInState;
  verdict(
    "(c) linkedin::set-headline::preview fills the form, names who sees it, and saves nothing",
    preview.ok &&
      preview.value.status === "preview" &&
      preview.value.shown?.headline === HEADLINE.headline &&
      preview.value.change.includes(PROFILE_AUDIENCE) &&
      afterPreview.writes.length === 0,
    JSON.stringify({ preview, writes: afterPreview.writes }, null, 1)
  );

  const noGate = yield* outcome(call(setHeadline, HEADLINE, fromHarness));
  verdict(
    "(d) linkedin::set-headline through the harness, no gate on the engine: refused",
    !noGate.ok && noGate.failure._tag === "NeedsPersonApproval",
    JSON.stringify(noGate, null, 1)
  );

  const gate = yield* startGate;
  yield* headline(gate);
  yield* moved(gate);
});

const worker = (name: string) =>
  layer({ description: "linkedin proof", name, version: "0.0.0" });

await Effect.runPromise(
  connectAccount(long).pipe(
    Effect.provide(worker("linkedin-proof")),
    Effect.scoped,
    Effect.orDie
  )
);
await Effect.runPromise(
  viaHarness.pipe(
    Effect.provide(worker("harness")),
    Effect.scoped,
    Effect.orDie
  )
);

const failed = verdict.failures();
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
