// Every function against a stand-in shaped like LinkedIn's pages, through web-sessions' own run,
// register and sign-in (its owners, previews, rules, pace and checks for a person), with a browser
// for the stand-in in place of iii's stock one. The steps this worker sends must work on forms of
// LinkedIn's shape, stay inside the pages it declares, save nothing before the person approves
// exactly that call (approval-gate with receipts standing in), and stop at LinkedIn's security
// check.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import {
  call,
  CurrentInvocation,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";
import { register, run, signIn } from "web-sessions/contracts";

// oxlint-disable-next-line import/no-relative-packages -- the kit's own functions, run here as on an engine
import { signInLive } from "../../web-sessions/src/account-functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { registerLive, runLive } from "../../web-sessions/src/functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { Operator } from "../../web-sessions/src/owners.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { paceWith } from "../../web-sessions/src/pace.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { settings as kitSettings } from "../../web-sessions/src/settings.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { memorySessions } from "../../web-sessions/src/store.ts";
// oxlint-disable-next-line import/no-relative-packages -- iii's secrets worker in memory, as the kit tests on
import { fakeSecrets } from "../../web-sessions/src/testing/secrets.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's own test settings
import { defaults as kitDefaults } from "../../web-sessions/tests/harness.ts";
import manifest from "../package.json" with { type: "json" };
import {
  addEducationByForm,
  addExperienceByForm,
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
  getProfile,
  previewAddEducationByForm,
  previewAddExperienceByForm,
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
import { EgressRoute } from "../src/egress.ts";
import { functionsAddingByForm } from "../src/functions.ts";
import { Vanities } from "../src/profile.ts";
import { settings } from "../src/settings.ts";
import { describeLinkedIn } from "../src/site.ts";
import { formBrowser } from "./stand-in/browser.ts";
import { CSRF_INPUT, PASSWORD, startStandIn, USER } from "./stand-in/site.ts";

const site = await startStandIn();

/** approval-gate with receipts, on every engine here: the person's allows are kept in it. */
const gate = new GateStandIn();

/** The agent's session, and the call options of the harness releasing a call held in it. */
const SESSION = "s_1";
const fromSession = { metadata: { __harness_session: SESSION } };

/**
 * The vault and web-sessions' own records in iii's secrets worker: the login a person keeps for
 * LinkedIn, and the site descriptions, owners and login bindings web-sessions writes there.
 */
const newVault = () =>
  new Map([
    ["LI_PW", PASSWORD],
    ["LI_USER", USER],
  ]);

/**
 * One engine: LinkedIn's functions, with a role and a school added through LinkedIn's form (the
 * path the worker refuses, proved here on its own), web-sessions' own and approval-gate's
 * receipts, on a test layer named `name`, beside a second named `connect` for the person's account manager. Engines
 * given the same `shared` (iii's state and secrets, and the sessions) see the same sites, owners
 * and accounts, so one named for another worker calls web-sessions as that worker would.
 */
const engine = (
  options: {
    readonly name?: string;
    readonly shared?: ReturnType<typeof sharedState>;
  } = {}
) => {
  const browser = formBrowser();
  const { sessions, state, vault } = options.shared ?? sharedState();
  // What web-sessions was asked to run, as iii's secrets stand-in passes every other call on.
  const runs: (typeof run.input.Type)[] = [];
  const secrets = fakeSecrets(vault);
  const intercept: typeof secrets = (request, proceed) => {
    if (request.functionId === run.id) {
      runs.push(Schema.decodeUnknownSync(run.input)(request.payload));
    }
    return secrets(request, proceed);
  };
  const named = (name: string, caller?: string) =>
    Layer.mergeAll(
      functionsAddingByForm,
      serve(runLive, registerLive, signInLive, gate.consume, engineInfo(true))
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          browser.layer,
          sessions,
          // Below web-sessions' floor of one second, to keep the tests quick; the worker never is.
          paceWith(0),
          kitSettings.of(kitDefaults),
          // As shipped: Connect manages accounts, and no site is pinned to another worker.
          Layer.succeed(Operator)({ managers: ["connect"], owners: {} }),
          settings.of({ pace_ms: 250, save_wait_ms: 2000 }),
          Vanities.layer,
          // The operator's allow for the engine's own address: the stand-in is on loopback.
          Layer.succeed(EgressRoute, { engineAddress: true, route: "" })
        )
      ),
      Layer.provideMerge(
        testLayer(
          caller === undefined
            ? { intercept, name, state }
            : { caller: { worker: caller }, intercept, name, state }
        )
      )
    );
  const on =
    (name: string, caller?: string) =>
    async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(named(name, caller)))
      );
  /** Calls made by the agent harness, as an agent's calls of the worker are. */
  const go = on(options.name ?? manifest.name, "harness");
  /** Calls that name no worker. */
  const unnamed = on(options.name ?? manifest.name);
  const asConnect = on("connect");
  /**
   * LinkedIn's own description, pointed at the stand-in and registered by the linkedin worker,
   * then the account signed in from the vault by Connect, the only caller that may pass a login.
   */
  const connected = async () => {
    const registered = ok(
      await on(manifest.name)(
        asWorker(
          call(register, { ...describeLinkedIn(250), origins: [site.origin] }),
          manifest.name
        )
      )
    );
    assert.deepEqual(registered, { contract: 2, site: "linkedin" });
    const out = ok(
      await asConnect(
        asWorker(
          call(signIn, {
            account: "personal",
            login: { password: "secret://LI_PW", username: "secret://LI_USER" },
            site: "linkedin",
          }),
          "connect"
        )
      )
    );
    assert.equal(out.state, "connected");
  };
  return { asConnect, browser, connected, go, runs, unnamed };
};

/** iii's state and secrets, and web-sessions' sessions, as one engine holds them. */
const sharedState = () => ({
  sessions: memorySessions(),
  state: memoryState(),
  vault: newVault(),
});

/**
 * Runs an effect as a call from the worker named `worker`, as the engine names a worker's calls.
 * The test layer names a caller only inside an invocation, so a test that calls web-sessions
 * directly says who it is.
 */
const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>, worker: string) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId: `${worker}::test`,
    invocationId: "test",
    within: undefined,
  });

/**
 * A change as the person makes it: its preview saves nothing (`check` runs in between, on the
 * profile as it was), the person allows exactly the save in approval-gate, and the save carries
 * the previews and saves it, spending that allow.
 */
const approved =
  <I, E, E2>(
    preview: FunctionSpec<I, typeof setHeadline.output.Type, E>,
    save: FunctionSpec<
      I & { readonly approved: { readonly [x: string]: string } },
      typeof setHeadline.output.Type,
      E2
    >
  ) =>
  (input: I, check?: () => void) =>
    Effect.gen(function* twice() {
      const first = yield* call(preview, input);
      assert.equal(first.status, "preview", first.change);
      assert.ok(Object.keys(first.previews ?? {}).length > 0, first.change);
      check?.();
      const saving = { ...input, approved: first.previews ?? {} };
      gate.allow(save, saving, SESSION);
      const second = yield* call(save, saving, fromSession);
      assert.equal(second.status, "saved", second.change);
      assert.equal(second.change, first.change);
      return second;
    });

const ok = <A>(
  result:
    | { readonly _tag: "Success"; readonly success: A }
    | { readonly _tag: "Failure"; readonly failure: unknown }
): A => {
  assert.ok(
    result._tag === "Success",
    result._tag === "Failure" ? JSON.stringify(result.failure) : ""
  );
  return result.success;
};

await test("reads the stand-in's profile, its lists and their ids, through LinkedIn's own pages", async () => {
  const e = engine();
  await e.connected();
  const profile = ok(await e.go(call(getProfile, {})));
  assert.equal(profile.account, "personal");
  assert.equal(profile.profile, "example-person-000");
  assert.equal(profile.name, "Example Person");
  assert.equal(profile.headline, "Engineer at Acme");
  assert.equal(profile.about, "I build things.");
  assert.equal(profile.open_to_work?.open, false);
  assert.deepEqual(profile.experience, [
    {
      company: "Acme · Full-time",
      dates: "1/2020 - Present",
      id: "12",
      title: "Engineer",
    },
  ]);
  assert.deepEqual(profile.skills, [{ id: "5", name: "Effect" }]);
  assert.equal(profile.education?.[0]?.id, "77");
  assert.equal(profile.featured?.[0]?.title, "My talk");
  assert.equal(e.browser.opened.open, 0, "every tab was closed");
});

await test("sets the headline and the about section on the stand-in's forms", async () => {
  const e = engine();
  await e.connected();
  ok(
    await e.go(
      Effect.gen(function* flow() {
        yield* approved(previewSetHeadline, setHeadline)(
          { headline: "Staff Engineer at Acme" },
          () => {
            assert.equal(site.profile.headline, "Engineer at Acme");
          }
        );
        yield* approved(previewSetAbout, setAbout)(
          { about: "Now I build bigger things." },
          () => {
            assert.equal(site.profile.about, "I build things.");
          }
        );
      })
    )
  );
  assert.equal(site.profile.headline, "Staff Engineer at Acme");
  assert.equal(site.profile.about, "Now I build bigger things.");
});

await test("adds, edits and removes a role, ticking 'currently working' only as needed, and switching off the share LinkedIn's form starts with", async () => {
  const e = engine();
  await e.connected();
  const seen = ok(
    await e.go(
      Effect.gen(function* flow() {
        const add = yield* approved(
          previewAddExperienceByForm,
          addExperienceByForm
        )({
          company: "Initech",
          employment_type: "contract",
          end: { month: 6, year: 2019 },
          location: "Springfield",
          location_type: "remote",
          start: { month: 2, year: 2018 },
          title: "Consultant",
        });
        const id =
          [...site.profile.roles].find(
            ([, r]) => r.title === "Consultant"
          )?.[0] ?? "";
        const added = { ...site.profile.roles.get(id) };
        const shared = site.profile.shared.get(id);
        const edited = yield* approved(
          previewEditExperience,
          editExperience
        )({
          end: "present",
          id,
          title: "Senior Consultant",
        });
        const after = { ...site.profile.roles.get(id) };
        const removed = yield* approved(
          previewRemoveExperience,
          removeExperience
        )({
          id,
        });
        return { add, added, after, edited, id, removed, shared };
      })
    )
  );
  assert.ok(
    seen.add.change.endsWith(", not shared with the person's network"),
    seen.add.change
  );
  assert.equal(seen.shared, false, "the share toggle was switched off");
  assert.deepEqual(seen.added, {
    company: "Initech",
    description: "",
    employment: "Contract",
    end: "6/2019",
    location: "Springfield",
    locationType: "Remote",
    start: "2/2018",
    title: "Consultant",
  });
  assert.equal(
    seen.edited.change,
    `Change the LinkedIn role "Consultant at Initech" (id ${seen.id}): end present and title "Senior Consultant"`
  );
  assert.equal(seen.after.end, null);
  assert.equal(seen.after.title, "Senior Consultant");
  assert.equal(
    seen.after.company,
    "Initech",
    "a field not named stays as it was"
  );
  assert.equal(
    seen.removed.change,
    `Remove the role "Senior Consultant at Initech" (id ${seen.id}) from the LinkedIn profile`
  );
  assert.equal(site.profile.roles.has(seen.id), false);
  assert.equal(site.profile.roles.has("12"), true, "only that role went");
});

await test("adds a school shared with the network as asked, edits and removes it; adds and removes a skill", async () => {
  const e = engine();
  await e.connected();
  const seen = ok(
    await e.go(
      Effect.gen(function* flow() {
        const add = yield* approved(
          previewAddEducationByForm,
          addEducationByForm
        )({
          degree: "BSc",
          end: { year: 2014 },
          school: "Example University",
          share_with_network: true,
          start: { year: 2011 },
        });
        const school =
          [...site.profile.schools].find(
            ([key, s]) => key !== "77" && s.school === "Example University"
          )?.[0] ?? "";
        const added = { ...site.profile.schools.get(school) };
        const shared = site.profile.shared.get(school);
        const edited = yield* approved(
          previewEditEducation,
          editEducation
        )({
          grade: "Example grade",
          id: school,
        });
        const after = { ...site.profile.schools.get(school) };
        const removed = yield* approved(
          previewRemoveEducation,
          removeEducation
        )({
          id: school,
        });
        yield* approved(previewAddSkill, addSkill)({ name: "TypeScript" });
        const skill =
          [...site.profile.skills].find(([, s]) => s === "TypeScript")?.[0] ??
          "";
        assert.notEqual(skill, "");
        yield* approved(previewRemoveSkill, removeSkill)({ id: skill });
        return { add, added, after, edited, removed, school, shared, skill };
      })
    )
  );
  assert.ok(
    seen.add.change.endsWith(", shared with the person's network"),
    seen.add.change
  );
  assert.equal(seen.shared, true, "the share toggle was left on, as asked");
  assert.deepEqual(seen.added, {
    degree: "BSc",
    end: "2014",
    field: "",
    grade: "",
    school: "Example University",
    start: "2011",
  });
  assert.equal(
    seen.edited.change,
    `Change the LinkedIn education "Example University" (id ${seen.school}): grade "Example grade"`
  );
  assert.equal(seen.after.grade, "Example grade");
  assert.equal(seen.after.degree, "BSc", "a field not named stays as it was");
  assert.equal(
    seen.removed.change,
    `Remove the education "Example University" (id ${seen.school}) from the LinkedIn profile`
  );
  assert.equal(site.profile.schools.has(seen.school), false);
  assert.equal(site.profile.schools.has("77"), true, "only that school went");
  assert.equal(site.profile.skills.has(seen.skill), false);
});

await test("turns open to work on for recruiters only, then off", async () => {
  const e = engine();
  await e.connected();
  const on = ok(
    await e.go(
      Effect.gen(function* flow() {
        yield* approved(
          previewSetOpenToWork,
          setOpenToWork
        )({
          open: true,
          titles: ["Staff Engineer"],
          visibility: "recruiters_only",
        });
        const shown =
          site.profile.open === null ? null : { ...site.profile.open };
        yield* approved(previewSetOpenToWork, setOpenToWork)({ open: false });
        return shown;
      })
    )
  );
  assert.deepEqual(on, {
    titles: ["Staff Engineer"],
    visibility: "RECRUITERS_ONLY",
  });
  assert.equal(site.profile.open, null);
});

await test("features a link and a post, and removes a featured item", async () => {
  const e = engine();
  await e.connected();
  ok(
    await e.go(
      Effect.gen(function* flow() {
        yield* approved(
          previewAddFeatured,
          addFeatured
        )({
          item: {
            kind: "link",
            title: "Slides",
            url: "https://example.com/slides",
          },
        });
        yield* approved(
          previewAddFeatured,
          addFeatured
        )({
          item: { kind: "post", post: "urn:li:activity:7" },
        });
        yield* approved(previewRemoveFeatured, removeFeatured)({ id: "3" });
      })
    )
  );
  assert.ok(
    [...site.profile.featured.values()].some(
      (f) => f.title === "Slides" && f.url === "https://example.com/slides"
    )
  );
  assert.ok(
    [...site.profile.featured.values()].some(
      (f) => f.title === "urn:li:activity:7"
    )
  );
  assert.equal(site.profile.featured.has("3"), false);
});

await test("an allowed change meets a form that changed since the preview: NotAsAgreed, and nothing is saved", async () => {
  const e = engine();
  await e.connected();
  const result = await e.go(
    Effect.gen(function* flow() {
      const input = { headline: "Approved headline" };
      const first = yield* call(previewSetHeadline, input);
      const saving = { ...input, approved: first.previews ?? {} };
      gate.allow(setHeadline, saving, SESSION);
      // The headline changes elsewhere between the preview and the person's allow.
      site.profile.headline = "Changed elsewhere";
      return yield* call(setHeadline, saving, fromSession);
    })
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(failure?._tag, "NotAsAgreed");
  assert.equal(site.profile.headline, "Changed elsewhere");
});

await test("an allow for one headline never saves another", async () => {
  const e = engine();
  await e.connected();
  const before = site.profile.headline;
  const result = await e.go(
    Effect.gen(function* flow() {
      const first = yield* call(previewSetHeadline, { headline: "Approved" });
      const previews = first.previews ?? {};
      gate.allow(
        setHeadline,
        { approved: previews, headline: "Approved" },
        SESSION
      );
      return yield* call(
        setHeadline,
        { approved: previews, headline: "Something else" },
        fromSession
      );
    })
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(failure?._tag, "NeedsPersonApproval");
  assert.equal(
    failure?._tag === "NeedsPersonApproval" ? failure.reason : "",
    "arguments_changed"
  );
  assert.equal(site.profile.headline, before);
});

const HELD = { headline: "Held headline" };

/**
 * What can surround a save without the person's allow of exactly it. In none of them may anything
 * be saved, or anything acting be sent: the save is refused before its write runs.
 */
const UNALLOWED: readonly {
  readonly what: string;
  /** What approval-gate did with the save, if it saw it. */
  readonly mode?: Mode;
  readonly reason: string;
  readonly options?: typeof fromSession;
}[] = [
  {
    mode: "hold",
    options: fromSession,
    reason: "not_allowed",
    what: "a hold alone: approval-gate holds this very call and the person has not decided",
  },
  {
    mode: "allow_rule",
    options: fromSession,
    reason: "not_allowed",
    what: "a standing rule that lets the call through",
  },
  {
    mode: "grant",
    options: fromSession,
    reason: "not_allowed",
    what: "an always-allow grant",
  },
  {
    mode: "full",
    options: fromSession,
    reason: "not_allowed",
    what: "a permissive mode, in which nothing is held",
  },
  {
    options: fromSession,
    reason: "not_allowed",
    what: "the previews passed back as approved, with no allow",
  },
  {
    mode: "person_allows",
    reason: "not_through_harness",
    what: "the person's allow, with the save made outside the harness's session",
  },
];

for (const { mode, options, reason, what } of UNALLOWED) {
  // oxlint-disable-next-line no-await-in-loop -- the cases share the stand-in's profile, one at a time
  await test(`a save is refused with NeedsPersonApproval, and nothing is saved: ${what}`, async () => {
    gate.clear();
    const e = engine();
    await e.connected();
    const before = site.profile.headline;
    const result = await e.go(
      Effect.gen(function* flow() {
        const first = yield* call(previewSetHeadline, HELD);
        assert.equal(first.status, "preview");
        const saving = { ...HELD, approved: first.previews ?? {} };
        if (mode !== undefined) {
          gate.decide(mode, SESSION, setHeadline.id, saving);
        }
        return yield* call(setHeadline, saving, options);
      })
    );
    const failure = result._tag === "Failure" ? result.failure : undefined;
    assert.equal(failure?._tag, "NeedsPersonApproval");
    assert.equal(
      failure?._tag === "NeedsPersonApproval" ? failure.reason : "",
      reason
    );
    assert.equal(site.profile.headline, before);
    // Only the preview's run reached web-sessions as a write, and it acts on nothing before it.
    const written = e.runs.filter((r) => r.intent !== "read");
    assert.equal(written.length, 1);
    assert.equal(
      written.some(
        (r) => r.intent !== "read" && r.intent.approved !== undefined
      ),
      false
    );
  });
}

await test("a form's hidden CSRF token and the page's CSRF meta tag read [withheld]; the worker needs neither, and saves still post the token", async () => {
  const e = engine();
  await e.connected();
  const read = ok(
    await e.go(
      Effect.gen(function* flow() {
        return yield* asWorker(
          call(run, {
            account: "personal",
            intent: "read",
            site: "linkedin",
            steps: [
              { do: "go", path: "/in/example-person-000/edit/intro/" },
              {
                as: "form",
                do: "read",
                fields: {
                  meta: { attr: "content", css: 'meta[name="csrf-token"]' },
                  token: { attr: "value", css: CSRF_INPUT },
                  token_text: { css: CSRF_INPUT },
                },
              },
            ],
          }),
          "linkedin"
        );
      })
    )
  );
  assert.deepEqual(read.results.form, {
    meta: "[withheld]",
    token: "[withheld]",
    token_text: "[withheld]",
  });
  // Every save in this file went through a form whose token the stand-in checks.
});

/** A call's outcome as `<tag>: <message>`, or Success. */
const tagOf = (
  result:
    | { readonly _tag: "Success" }
    | {
        readonly _tag: "Failure";
        readonly failure: { readonly _tag: string; readonly message: string };
      }
) =>
  result._tag === "Failure"
    ? `${result.failure._tag}: ${result.failure.message}`
    : result._tag;

await test("only the linkedin worker may act on LinkedIn in web-sessions", async () => {
  const shared = sharedState();
  const own = engine({ shared });
  const other = engine({ name: "another-worker", shared });
  await own.connected();
  const asked = call(run, {
    account: "personal",
    intent: "read",
    site: "linkedin",
    steps: [{ do: "go", path: "/in/me/" }],
  });
  ok(await own.go(asWorker(asked, "linkedin")));
  // Another worker, on the same engine's state: its run and its registration of the site.
  assert.match(
    tagOf(await other.go(asWorker(asked, "another-worker"))),
    /^NotAllowed: .*another-worker does not own linkedin/u
  );
  assert.match(
    tagOf(
      await other.go(
        asWorker(
          call(register, { ...describeLinkedIn(250), origins: [site.origin] }),
          "another-worker"
        )
      )
    ),
    /^NotAllowed: .*belongs to the worker linkedin/u
  );
  // A call that names no worker.
  assert.match(
    tagOf(await own.unnamed(asked)),
    /^NotAllowed: .*names no worker/u
  );
  // Only Connect passes a vault login, the site's own worker included.
  assert.match(
    tagOf(
      await own.go(
        asWorker(
          call(signIn, {
            account: "personal",
            login: { password: "secret://LI_PW", username: "secret://LI_USER" },
            site: "linkedin",
          }),
          "linkedin"
        )
      )
    ),
    /^NotAllowed: .*account manager/u
  );
});

await test("LinkedIn's security check stops the run with NeedsPerson before anything is changed", async () => {
  const e = engine();
  await e.connected();
  const before = site.profile.headline;
  const result = await e.go(
    Effect.gen(function* flow() {
      site.mode.checkpoint = true;
      return yield* call(previewSetHeadline, { headline: "Should not land" });
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          site.mode.checkpoint = false;
        })
      )
    )
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(failure?._tag, "NeedsPerson");
  assert.equal(
    failure?._tag === "NeedsPerson" ? failure.why : "",
    "confirm_identity"
  );
  assert.equal(site.profile.headline, before);
});

await test("LinkedIn's captcha is NeedsPerson captcha", async () => {
  const e = engine();
  await e.connected();
  const result = await e.go(
    Effect.gen(function* flow() {
      site.mode.captcha = true;
      return yield* call(getProfile, { sections: [] });
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          site.mode.captcha = false;
        })
      )
    )
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(
    failure?._tag === "NeedsPerson" ? failure.why : failure?._tag,
    "captcha"
  );
});

await site.close();
