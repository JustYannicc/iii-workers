import assert from "node:assert/strict";

import type { Effect } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  addEducation,
  addExperience,
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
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
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import { fromSession, harness, SESSION } from "./harness.ts";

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

test("reads, previews and approved changes leave routing to web-sessions", async () => {
  await Promise.all(
    EVERY.map(async (fn) => {
      const h = harness();
      await h.go(fn.call());
      assert.ok(h.runs.length > 0, fn.id);
      if (fn.saved !== undefined) {
        const save = fn.saved();
        save.allow(h.gate);
        const before = h.runs.length;
        await h.go(save.call());
        assert.ok(h.runs.length > before, fn.id);
        assert.equal(h.gate.size, 0, fn.id);
      }
      for (const run of h.runs) {
        assert.equal("require_egress" in run, false, fn.id);
      }
    })
  );
});
