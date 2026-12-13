// The skill add's preview on web-sessions' own test kit (`web-sessions/testing`): its real run,
// rules and browser stand-in against the stand-in's pages, scripted. The kit's browser reads a
// field's live value after typing, so the preview right before Save reads what was typed. A save
// from anything but the agent harness is refused before anything is sent; the approved save is
// proved in stand-in.test.ts, whose engine names the harness as caller and linkedin as the
// worker it serves, which the kit's engines, one name each, do not.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { withWebSessions } from "web-sessions/testing";

import { addSkill, previewAddSkill } from "../src/contracts.ts";
import { EgressRoute } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { Vanities } from "../src/profile.ts";
import { settings } from "../src/settings.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import { linkedin } from "../src/site.ts";
import { scriptedSkillPages } from "./stand-in/site.ts";

const gate = new GateStandIn();

const linkedinFunctions = Layer.mergeAll(
  functions,
  serve(gate.consume, engineInfo(true))
).pipe(
  Layer.provide(
    Layer.mergeAll(
      settings.of({ pace_ms: 250, save_wait_ms: 2000 }),
      Vanities.layer,
      Layer.succeed(EgressRoute, { engineAddress: true, route: "" })
    )
  )
);

const ADD = { audience: PROFILE_AUDIENCE, name: "TypeScript" } as const;

await test("on web-sessions' test kit, a skill's preview types it, reads it live right before Save, and saves nothing; a save outside the harness sends nothing", async () => {
  const { pages, profile } = scriptedSkillPages();
  const h = await withWebSessions(linkedin, pages, {
    functions: linkedinFunctions,
  });
  try {
    const previewed = await h.run(call(previewAddSkill, ADD));
    assert.ok(
      previewed._tag === "Success",
      previewed._tag === "Failure" ? previewed.failure.message : ""
    );
    assert.equal(previewed.success.status, "preview");
    assert.deepEqual(previewed.success.shown, { skill: "TypeScript" });
    assert.deepEqual(h.typed(), ["TypeScript"]);
    gate.allow(addSkill, ADD, "s_1");
    const saved = await h.run(
      call(addSkill, ADD, { metadata: { __harness_session: "s_1" } })
    );
    assert.equal(
      saved._tag === "Failure" && saved.failure._tag === "NeedsPersonApproval"
        ? saved.failure.reason
        : saved._tag,
      "not_through_harness"
    );
    assert.deepEqual(
      h.seen.filter((r) => r.method !== "GET"),
      [],
      "nothing was posted"
    );
    assert.equal([...profile.skills.values()].includes("TypeScript"), false);
  } finally {
    await h.close();
  }
});
