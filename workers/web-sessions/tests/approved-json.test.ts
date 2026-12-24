// A json write a person approved, end to end: person-approval's own requirePersonApproval against
// its stand-in for approval-gate, the proof taken by approvedJson, and the request sent to the
// stand-in shop. No approval, no request; what the body holds must be what the person approved;
// web-sessions sends only the request the approval was built for.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { afterAll, test } from "vitest";

import type { ApprovedJson } from "../src/approved-json.ts";
import { json, register, signIn } from "../src/contracts.ts";
import { tellsWhat, unapprovedPlaces } from "../src/deletion.ts";
import { defineSite } from "../src/site.ts";
import { asWorker, harness } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

const site = await startStandIn();
const shop = defineSite(describeStandIn(site.origin));
const vault = { SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const account = "personal";
const session = { metadata: { __harness_session: "s_1" } };

const sent = () =>
  site.requests.filter((r) => r === "DELETE /api/cart/milk").length;

/** A note to someone, sent through one of the shop's own endpoints. */
const Note = Schema.Struct({ text: Schema.String, to: Schema.String });
const note = { text: "Milk is gone", to: "Ada" };

/** What the send function answers: how its write ended, as a tag. */
const Ended = Schema.Struct({ ended: Schema.String });

const sendNote = defineFunction({
  approvalDescribe: "stand-in-shop::notes::send::describe",
  description: "Sends a note through the shop.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::notes::send",
  input: Note,
  onBehalf: "sends",
  output: Ended,
});

/** The request for a note, and what of it the person approved. */
const requestFor = (n: typeof Note.Type, body?: Schema.Json): ApprovedJson => ({
  account,
  binds: { "/message/text": n.text, "/message/to": n.to },
  body: body ?? { message: { text: n.text, to: n.to } },
  method: "DELETE",
  path: "/api/cart/milk",
  terms: { recipient: "/message/to" },
});

const ended = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.result,
    Effect.map((r) => ({
      ended: r._tag === "Success" ? "ok" : r.failure._tag,
    }))
  );

/** The handler as a service worker writes it, with how it builds its request. */
const sendNoteLive = (build: (n: typeof Note.Type) => ApprovedJson) =>
  implement(sendNote, (n) =>
    Effect.gen(function* send() {
      const proof = yield* requirePersonApproval(sendNote);
      return yield* ended(
        shop
          .approvedJson(proof, build(n))
          .pipe(Effect.flatMap((intent) => shop.json(intent)))
      );
    })
  );

/** One engine: web-sessions, the gate stand-in and the shop's function; calls from the harness. */
const sendAs = async <A, E>(
  gate: GateStandIn,
  build: (n: typeof Note.Type) => ApprovedJson,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const h = harness({
    caller: "harness",
    functions: serve(sendNoteLive(build), gate.consume, engineInfo(true)),
    vault,
  });
  return await Effect.runPromise(
    Effect.gen(function* flow() {
      yield* asWorker(
        Effect.gen(function* setUp() {
          yield* call(register, shop.site);
          yield* call(signIn, { account, login, site: shop.site.id });
        })
      );
      const before = sent();
      const answer = yield* Effect.result(effect);
      return { answer, sent: sent() - before };
    }).pipe(Effect.provide(h.worker))
  );
};

const endedAs = async (build: (n: typeof Note.Type) => ApprovedJson) => {
  const gate = new GateStandIn();
  gate.allow(sendNote, note, "s_1");
  const { answer, sent: count } = await sendAs(
    gate,
    build,
    call(sendNote, note, session)
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  return { ended: answer.success.ended, sent: count };
};

test("a person's allow gives the send a proof, and the json write it builds is sent once", async () => {
  assert.deepEqual(await endedAs((n) => requestFor(n)), {
    ended: "ok",
    sent: 1,
  });
});

test("without the person's allow there is no proof, and nothing is sent", async () => {
  const { answer, sent: count } = await sendAs(
    new GateStandIn(),
    (n) => requestFor(n),
    call(sendNote, note, session)
  );
  assert.ok(answer._tag === "Failure", JSON.stringify(answer));
  assert.deepEqual(
    { sent: count, tag: answer.failure._tag },
    { sent: 0, tag: "NeedsPersonApproval" }
  );
});

test("a body that holds anything but what the person approved where it is bound is refused, and nothing is sent", async () => {
  const results = {
    // The place bound holds another recipient than the approved one.
    otherBody: await endedAs((n) =>
      requestFor(n, { message: { text: n.text, to: "Eve" } })
    ),
    // A fact bound that is not among the arguments the person approved.
    stray: await endedAs((n) => ({
      ...requestFor(n),
      binds: { "/message/text": n.text, "/message/to": "Eve" },
      body: { message: { text: n.text, to: "Eve" } },
    })),
    // A send whose terms name no recipient among the bound places.
    noTerms: await endedAs((n) => ({ ...requestFor(n), terms: {} })),
    // Nothing bound at all.
    nothingBound: await endedAs((n) => ({ ...requestFor(n), binds: {} })),
  };
  assert.deepEqual(results, {
    noTerms: { ended: "NotAllowed", sent: 0 },
    nothingBound: { ended: "NotAllowed", sent: 0 },
    otherBody: { ended: "NotAllowed", sent: 0 },
    stray: { ended: "NotAllowed", sent: 0 },
  });
});

test("web-sessions sends only the request an approval was built for, and an approval set by hand is refused", async () => {
  const { answer, sent: count } = await sendAs(
    new GateStandIn(),
    (n) => requestFor(n),
    asWorker(
      Effect.gen(function* byHand() {
        const body = { message: note };
        // A digest that is not this request's, straight to web-sessions: refused before sending.
        const other = yield* ended(
          call(json, {
            account,
            approved: "0".repeat(64),
            body,
            method: "DELETE",
            path: "/api/cart/milk",
            site: shop.site.id,
          })
        );
        // Through the kit, an approval set by hand is refused before it reaches web-sessions.
        const kit = yield* ended(
          shop.json({
            account,
            // An approval is the kit's to attach, from approvedJson; set by hand it is refused.
            approved: "0".repeat(64),
            body,
            method: "DELETE",
            path: "/api/cart/milk",
          })
        );
        return { kit: kit.ended, other: other.ended };
      })
    )
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(
    { ...answer.success, sent: count },
    { kit: "NotAllowed", other: "NotAllowed", sent: 0 }
  );
});

test("an approved json write is sent once: the same intent again is refused, and nothing more is sent", async () => {
  const gate = new GateStandIn();
  gate.allow(sendNote, note, "s_1");
  const twice = implement(sendNote, (n) =>
    Effect.gen(function* send() {
      const proof = yield* requirePersonApproval(sendNote);
      return yield* shop.approvedJson(proof, requestFor(n)).pipe(
        Effect.flatMap((intent) =>
          Effect.all([ended(shop.json(intent)), ended(shop.json(intent))])
        ),
        Effect.map(([first, again]) => ({
          ended: `${first.ended}, then ${again.ended}`,
        })),
        Effect.catchTag("NotAllowed", () =>
          Effect.succeed({ ended: "not built" })
        )
      );
    })
  );
  const h = harness({
    caller: "harness",
    functions: serve(twice, gate.consume, engineInfo(true)),
    vault,
  });
  const result = await Effect.runPromise(
    Effect.gen(function* flow() {
      yield* asWorker(
        Effect.gen(function* setUp() {
          yield* call(register, shop.site);
          yield* call(signIn, { account, login, site: shop.site.id });
        })
      );
      const before = sent();
      const answer = yield* call(sendNote, note, session);
      return { answer, sent: sent() - before };
    }).pipe(Effect.provide(h.worker))
  );
  assert.deepEqual(result, {
    answer: { ended: "ok, then NotAllowed" },
    sent: 1,
  });
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
// ---- What the path and the query hold ---------------------------------------------------------

/** A place others compete for, taken through an endpoint whose lesson is in its path. */
const Lesson = Schema.Struct({ lesson_id: Schema.Int });
const lesson = { lesson_id: 800_001 };

const enrol = defineFunction({
  approvalDescribe: "stand-in-shop::lessons::enrol::describe",
  description: "Takes a place in a lesson.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::lessons::enrol",
  input: Lesson,
  onBehalf: "sends",
  output: Ended,
});

/** The enrolment as asvz sends it: the lesson in the path, an empty body. */
const enrolment = (
  l: typeof Lesson.Type,
  given = String(l.lesson_id)
): ApprovedJson => ({
  account,
  binds: { "{lesson}": given },
  body: {},
  method: "DELETE",
  params: { lesson: given },
  path: "/api/lessons/{lesson}/enrollment",
  terms: { recipient: "{lesson}" },
});

const lessonsSent = (id: string) =>
  site.requests.filter((r) => r === `DELETE /api/lessons/${id}/enrollment`)
    .length;

/** Runs a function with the person's allow, its request built by `build`; how it ended. */
const allowedAs = async <I>(
  contract: FunctionSpec<I, typeof Ended.Type, NeedsPersonApproval>,
  args: I,
  build: (input: I) => ApprovedJson
) => {
  const gate = new GateStandIn();
  gate.allow(contract, args, "s_1");
  const live = implement(contract, (input) =>
    Effect.gen(function* send() {
      const proof = yield* requirePersonApproval(contract);
      return yield* ended(
        shop
          .approvedJson(proof, build(input))
          .pipe(Effect.flatMap((intent) => shop.json(intent)))
      );
    })
  );
  const h = harness({
    caller: "harness",
    functions: serve(live, gate.consume, engineInfo(true)),
    vault,
  });
  return await Effect.runPromise(
    Effect.gen(function* flow() {
      yield* asWorker(
        Effect.gen(function* setUp() {
          yield* call(register, shop.site);
          yield* call(signIn, { account, login, site: shop.site.id });
        })
      );
      const answer = yield* call(contract, args, session);
      return answer.ended;
    }).pipe(Effect.provide(h.worker))
  );
};

const enrolledAs = async (build: (l: typeof Lesson.Type) => ApprovedJson) =>
  await allowedAs(enrol, lesson, build);

test("a path placeholder binds an approved number in its decimal form, and the filled path is what is sent", async () => {
  const before = lessonsSent("800001");
  assert.equal(await enrolledAs((l) => enrolment(l)), "ok");
  assert.equal(lessonsSent("800001") - before, 1);
});

test("a path value the person did not approve, or a placeholder with no value, is refused before anything is sent", async () => {
  const results = {
    // 0800001 is not the decimal form of the approved 800001.
    padded: await enrolledAs((l) => enrolment(l, "0800001")),
    // The path asks for {lesson}, and nothing fills it.
    unfilled: await enrolledAs((l) => ({ ...enrolment(l), params: {} })),
    // The bind names the approved lesson, while the path is filled with another.
    otherInPath: await enrolledAs((l) => ({
      ...enrolment(l),
      params: { lesson: "800002" },
    })),
    // A param that fills no placeholder.
    stray: await enrolledAs((l) => ({
      ...enrolment(l),
      params: { lesson: String(l.lesson_id), seat: "4" },
    })),
  };
  assert.deepEqual(results, {
    otherInPath: "NotAllowed",
    padded: "NotAllowed",
    stray: "NotAllowed",
    unfilled: "NotAllowed",
  });
  assert.equal(lessonsSent("0800001"), 0);
});

test("a query value binds too", async () => {
  const before = site.requests.length;
  assert.equal(
    await enrolledAs((l) => ({
      account,
      binds: { "?lesson": String(l.lesson_id) },
      body: {},
      method: "DELETE",
      path: "/api/lessons/enrollment",
      query: { lesson: String(l.lesson_id) },
      terms: { recipient: "?lesson" },
    })),
    "ok"
  );
  assert.ok(
    site.requests.slice(before).includes("DELETE /api/lessons/enrollment"),
    JSON.stringify(site.requests.slice(before))
  );
});

const Record = Schema.Struct({ lesson_id: Schema.Int, title: Schema.String });
const record = { lesson_id: 800_001, title: "Boxing, 3 May" };

const forget = defineFunction({
  approvalDescribe: "stand-in-shop::records::forget::describe",
  description: "Deletes the record of a lesson for good.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::records::forget",
  input: Record,
  onBehalf: "deletes_for_good",
  output: Ended,
});

/** Deletes the record with the person's allow, its request changed by `fields`; how it ended. */
const forgetAs = async (fields: Partial<ApprovedJson>) =>
  await allowedAs(forget, record, (r) => ({
    ...enrolment(r),
    named: r.title,
    terms: { removed: ["{lesson}"] },
    ...fields,
  }));

test("a json deletion for good sends only what the person approved, and tells them what goes", async () => {
  const before = lessonsSent("800001");
  const [fixed, idOnly, otherName, all] = await Promise.all([
    // The worker's own value, the same in every call, and said to be so.
    forgetAs({ body: { confirm: true }, fixed: ["/confirm"] }),
    // Only the id, or a name the person did not approve.
    forgetAs({ named: undefined }),
    forgetAs({ named: "Yoga, 4 May" }),
    // What could widen the deletion.
    forgetAs({ body: { all: true } }),
  ]);
  assert.deepEqual(
    { all, fixed, idOnly, otherName },
    {
      all: "NotAllowed",
      fixed: "ok",
      idOnly: "NotAllowed",
      otherName: "NotAllowed",
    }
  );
  assert.equal(lessonsSent("800001") - before, 1);
});

test("a deletion writes no query into its path, and an object's keys are what the person approved", async () => {
  const before = lessonsSent("800001");
  const picks = async (sel: Schema.Json) =>
    await forgetAs({
      binds: { "/sel": sel, "{lesson}": "800001" },
      body: { sel },
    });
  const [inPath, strayKey, deepKey, approvedKey] = await Promise.all([
    forgetAs({ path: "/api/lessons/{lesson}/enrollment?all=true" }),
    // The id that goes stands as a key: nobody approved this one.
    picks({ "ZZ-never-approved": "800001" }),
    picks([{ title: { "ZZ-never-approved": "800001" } }]),
    // An approved id as the key, or a name the arguments have themselves.
    picks({ "800001": "800001", title: "Boxing, 3 May" }),
  ]);
  assert.deepEqual(
    { approvedKey, deepKey, inPath, strayKey },
    {
      approvedKey: "ok",
      deepKey: "NotAllowed",
      inPath: "NotAllowed",
      strayKey: "NotAllowed",
    }
  );
  assert.equal(lessonsSent("800001") - before, 1);
});

test("what a deletion sends is bound or fixed, wherever it is, and nothing empty counts as bound", () => {
  const binds = { "/item": "Milk", "{lesson}": "800001" };
  const params = { lesson: "800001" };
  const places = (request: Partial<Parameters<typeof unapprovedPlaces>[0]>) =>
    unapprovedPlaces({ binds, params, ...request });
  assert.deepEqual(places({}), []);
  assert.deepEqual(places({ body: {} }), []);
  assert.deepEqual(places({ body: { item: { name: "Milk" } } }), []);
  assert.deepEqual(places({ body: { all: true }, fixed: ["/all"] }), []);
  assert.deepEqual(places({ body: { all: true, item: "Milk" } }), ["/all"]);
  assert.deepEqual(places({ body: { "a/b": [1, { c: null }] } }), [
    "/a~1b/0",
    "/a~1b/1/c",
  ]);
  assert.deepEqual(places({ query: { scope: "all" } }), ["?scope"]);
  assert.deepEqual(places({ params: { lesson: "800001", seat: "4" } }), [
    "{seat}",
  ]);
  // An empty list of ids can mean all of them, bound or not.
  assert.deepEqual(places({ body: { item: [] } }), ["/item"]);
  assert.deepEqual(places({ body: [] }), [""]);
});

test("what tells a person what goes: a name or a date, never an id or something unseen", () => {
  for (const name of [
    "1984",
    "report-2024",
    "2024-12-24",
    "Milk",
    "🥛 1",
    "牛乳",
  ]) {
    assert.ok(tellsWhat(name), name);
  }
  for (const nothing of [
    "800001",
    "  ",
    "\u200B",
    // Letters and symbols that show nothing: two Hangul fillers and the empty Braille pattern.
    "\u3164",
    "\uFFA0",
    "\u2800",
    // Nothing a person could name it by.
    "-",
    "—",
    "🥛",
    "\u3164800001",
    "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    "507f1f77bcf86cd799439011",
    "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf",
  ]) {
    assert.ok(!tellsWhat(nothing), nothing);
  }
});

afterAll(async () => {
  await site.close();
});
