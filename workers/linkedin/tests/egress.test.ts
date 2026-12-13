// Where LinkedIn sees the person from, as the machine's operator says in the worker's environment:
// a route (LINKEDIN_EGRESS_ROUTE) every run requires, or the engine's own address only when allowed
// outright (LINKEDIN_ALLOW_ENGINE_ADDRESS=1). With neither, every function that opens a page fails
// with ExitNodeRequired and nothing is sent; a save asks for the person's approval first, so it
// spends the allow before it is refused. Exempt are the functions that open no page whatever the
// egress: the refusals (refusals.test.ts), turning Open to work off, featuring an upload, and the
// describe functions.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ConfigProvider, Effect, Layer } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";

import {
  addEducation,
  addExperience,
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
  ExitNodeRequired,
  getProfile,
  previewAddEducation,
  previewAddExperience,
  previewAddFeatured,
  previewAddSkill,
  previewEditEducation,
  previewEditExperience,
  previewRemoveEducation,
  previewRemoveExperience,
  previewRemoveFeatured,
  previewRemoveSkill,
  previewSetAbout,
  previewSetHeadline,
  previewSetOpenToWork,
  removeEducation,
  removeExperience,
  removeFeatured,
  removeSkill,
  setAbout,
  setHeadline,
  setOpenToWork,
} from "../src/contracts.ts";
import { egressRouteFromEnvironment, requiredRoute } from "../src/egress.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import { fromSession, harness, SESSION } from "./harness.ts";

const routeWith = async (env: Record<string, string>) =>
  await Effect.runPromise(
    Effect.result(requiredRoute).pipe(
      Effect.provide(
        egressRouteFromEnvironment.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
        )
      )
    )
  );

await test("the route is the one the worker's environment names; the engine's own address only on LINKEDIN_ALLOW_ENGINE_ADDRESS=1", async () => {
  const named = await routeWith({ LINKEDIN_EGRESS_ROUTE: " home " });
  assert.ok(named._tag === "Success", JSON.stringify(named));
  assert.equal(named.success, "home");
  const engine = await routeWith({ LINKEDIN_ALLOW_ENGINE_ADDRESS: "1" });
  assert.ok(engine._tag === "Success", JSON.stringify(engine));
  assert.equal(engine.success, null);
});

await test("unset, empty, not a route's name, or an allow other than 1: ExitNodeRequired naming the variable", async () => {
  const results = await Promise.all(
    [
      {},
      { LINKEDIN_EGRESS_ROUTE: "" },
      { LINKEDIN_ALLOW_ENGINE_ADDRESS: "true" },
      { LINKEDIN_ALLOW_ENGINE_ADDRESS: "0" },
      {
        LINKEDIN_ALLOW_ENGINE_ADDRESS: "1",
        LINKEDIN_EGRESS_ROUTE: "Home Route",
      },
    ].map(routeWith)
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ExitNodeRequired,
      JSON.stringify(result)
    );
    assert.equal(result.failure.variable, "LINKEDIN_EGRESS_ROUTE");
  }
});

/** A read's call, with input its contract accepts. */
const reading = <I, O, E>(fn: FunctionSpec<I, O, E>, input: I) => ({
  call: (): Effect.Effect<unknown, unknown, IIIWorker> => call(fn, input),
  id: fn.id,
  saved: undefined,
});

/** A change: its preview's call, and its save with the same input, which the person allows. */
const change = <I, O, E, O2, E2>(
  preview: FunctionSpec<I, O, E>,
  save: FunctionSpec<I, O2, E2>,
  input: I
) => ({
  call: (): Effect.Effect<unknown, unknown, IIIWorker> => call(preview, input),
  id: preview.id,
  saved: () => ({
    allow: (gate: ReturnType<typeof harness>["gate"]) => {
      gate.allow(save, input, SESSION);
    },
    call: (): Effect.Effect<unknown, unknown, IIIWorker> =>
      call(save, input, fromSession),
  }),
});

const audience = PROFILE_AUDIENCE;

/** Every served function that opens a page on LinkedIn, each kind of featured item that does. */
const EVERY = [
  reading(getProfile, {}),
  change(previewSetHeadline, setHeadline, {
    audience,
    headline: "Staff Engineer",
  }),
  change(previewSetAbout, setAbout, { about: "I build things.", audience }),
  change(previewAddExperience, addExperience, {
    company: "Acme",
    end: "present",
    share_with_network: false,
    start: { month: 1, year: 2020 },
    title: "Engineer",
  }),
  change(previewEditExperience, editExperience, {
    audience,
    id: "12",
    title: "Engineer",
  }),
  change(previewRemoveExperience, removeExperience, {
    audience,
    id: "12",
    title: "Engineer",
  }),
  change(previewAddEducation, addEducation, {
    school: "Example University",
    share_with_network: false,
  }),
  change(previewEditEducation, editEducation, {
    audience,
    grade: "6",
    id: "77",
  }),
  change(previewRemoveEducation, removeEducation, {
    audience,
    id: "77",
    school: "Example University",
  }),
  change(previewAddSkill, addSkill, { audience, name: "Effect" }),
  change(previewRemoveSkill, removeSkill, {
    audience,
    id: "5",
    name: "Effect",
  }),
  change(previewSetOpenToWork, setOpenToWork, {
    open: true,
    visibility: "all_members",
  }),
  change(previewAddFeatured, addFeatured, {
    audience,
    item: { kind: "link", url: "https://example.com/a" },
  }),
  change(previewAddFeatured, addFeatured, {
    audience,
    item: { kind: "post", post: "urn:li:activity:7" },
  }),
  change(previewRemoveFeatured, removeFeatured, {
    audience,
    id: "3",
    title: "My talk",
  }),
];

await test("with no route named and the engine's address not allowed, every function that opens a page fails with ExitNodeRequired and sends nothing; a save the person allowed spends the allow first", async () => {
  await Promise.all(
    EVERY.map(async (fn) => {
      const h = harness(undefined, { engineAddress: false });
      const result = await h.go(fn.call());
      assert.ok(
        result._tag === "Failure" && result.failure instanceof ExitNodeRequired,
        `${fn.id}: ${JSON.stringify(result)}`
      );
      if (fn.saved !== undefined) {
        // A save the person allowed asks first, spending the allow, then is refused the same way.
        const save = fn.saved();
        save.allow(h.gate);
        const saved = await h.go(save.call());
        assert.ok(
          saved._tag === "Failure" && saved.failure instanceof ExitNodeRequired,
          `${fn.id}: ${JSON.stringify(saved)}`
        );
        assert.equal(h.gate.size, 0, `${fn.id}: the allow is spent`);
      }
      assert.equal(h.runs.length, 0, `${fn.id}: nothing was sent`);
    })
  );
});

await test("with a route named, every run of every function that opens a page requires it", async () => {
  await Promise.all(
    EVERY.map(async (fn) => {
      const h = harness(undefined, { egress: "home", engineAddress: false });
      await h.go(fn.call());
      assert.ok(h.runs.length > 0, `${fn.id}: a page was opened`);
      if (fn.saved !== undefined) {
        assert.ok(
          h.runs.some((run) => run.intent !== "read"),
          `${fn.id}: its change reached the preview`
        );
      }
      for (const run of h.runs) {
        assert.equal(run.require_egress, "home", fn.id);
      }
    })
  );
});

await test("with the engine's own address allowed and no route named, runs leave by web-sessions' default and require none", async () => {
  await Promise.all(
    EVERY.map(async (fn) => {
      const h = harness(undefined, { engineAddress: true });
      await h.go(fn.call());
      assert.ok(h.runs.length > 0, `${fn.id}: a page was opened`);
      for (const run of h.runs) {
        assert.equal("require_egress" in run, false, fn.id);
      }
    })
  );
});
