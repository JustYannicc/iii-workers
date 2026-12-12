// Where LinkedIn sees the person from, as the machine's operator says in the worker's environment:
// a route (LINKEDIN_EGRESS_ROUTE) every run requires, or the engine's own address only when allowed
// outright (LINKEDIN_ALLOW_ENGINE_ADDRESS=1). With neither, every function that opens a page fails
// with ExitNodeRequired and nothing is sent; a save asks for the person's approval first, so it
// spends the allow before it is refused. Exempt are the functions that open no page whatever the
// egress: the refusals (refusals.test.ts), adding a role or a school, featuring an upload, and the
// describe functions.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ConfigProvider, Effect, Layer } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";

import {
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
  ExitNodeRequired,
  getProfile,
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
import { fromSession, harness, SESSION } from "./harness.ts";
import type { plain as plainAnswer, RunInput } from "./harness.ts";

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

/** A change: its preview's call, and its save with `approved`, which the person allows. */
const change = <I, O, E, O2, E2>(
  preview: FunctionSpec<I, O, E>,
  save: FunctionSpec<
    I & { readonly approved: { readonly [x: string]: string } },
    O2,
    E2
  >,
  input: I
) => ({
  call: (): Effect.Effect<unknown, unknown, IIIWorker> => call(preview, input),
  id: preview.id,
  saved: (approved: Readonly<Record<string, string>>) => {
    const saving = { ...input, approved };
    return {
      allow: (gate: ReturnType<typeof harness>["gate"]) => {
        gate.allow(save, saving, SESSION);
      },
      call: (): Effect.Effect<unknown, unknown, IIIWorker> =>
        call(save, saving, fromSession),
    };
  },
});

/** Every served function that opens a page on LinkedIn, each kind of featured item that does. */
const EVERY = [
  reading(getProfile, {}),
  change(previewSetHeadline, setHeadline, { headline: "Staff Engineer" }),
  change(previewSetAbout, setAbout, { about: "I build things." }),
  change(previewEditExperience, editExperience, {
    id: "12",
    title: "Engineer",
  }),
  change(previewRemoveExperience, removeExperience, { id: "12" }),
  change(previewEditEducation, editEducation, { grade: "6", id: "77" }),
  change(previewRemoveEducation, removeEducation, { id: "77" }),
  change(previewAddSkill, addSkill, { name: "Effect" }),
  change(previewRemoveSkill, removeSkill, { id: "5" }),
  change(previewSetOpenToWork, setOpenToWork, {
    open: true,
    visibility: "all_members",
  }),
  change(previewSetOpenToWork, setOpenToWork, { open: false }),
  change(previewAddFeatured, addFeatured, {
    item: { kind: "link", url: "https://example.com/a" },
  }),
  change(previewAddFeatured, addFeatured, {
    item: { kind: "post", post: "urn:li:activity:7" },
  }),
  change(previewRemoveFeatured, removeFeatured, { id: "3" }),
];

/** web-sessions reading a form: every field asked for, empty; anything else as by default. */
const blankForm = (input: RunInput, plain: typeof plainAnswer) => {
  const read = input.steps.find((s) => s.do === "read" && s.as === "form");
  return input.intent === "read" && read?.do === "read"
    ? Effect.succeed({
        account: "personal",
        results: {
          form: Object.fromEntries(
            Object.keys(read.fields).map((key) => [key, null])
          ),
        },
      })
    : plain(input);
};

await test("with no route named and the engine's address not allowed, every function that opens a page fails with ExitNodeRequired and sends nothing; a save the person allowed spends the allow first", async () => {
  await Promise.all(
    EVERY.map(async (fn) => {
      const h = harness(blankForm, { engineAddress: false });
      const result = await h.go(fn.call());
      assert.ok(
        result._tag === "Failure" && result.failure instanceof ExitNodeRequired,
        `${fn.id}: ${JSON.stringify(result)}`
      );
      if (fn.saved !== undefined) {
        // A save the person allowed asks first, spending the allow, then is refused the same way.
        const save = fn.saved({ change_0: "0".repeat(64) });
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
      const h = harness(blankForm, { egress: "home", engineAddress: false });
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
      const h = harness(blankForm, { engineAddress: true });
      await h.go(fn.call());
      assert.ok(h.runs.length > 0, `${fn.id}: a page was opened`);
      for (const run of h.runs) {
        assert.equal("require_egress" in run, false, fn.id);
      }
    })
  );
});
