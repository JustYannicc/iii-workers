// Every function against a stand-in shaped like LinkedIn's pages, through web-sessions' own run,
// register and sign-in (its owners, previews, rules, pace and checks for a person), with a browser
// for the stand-in in place of iii's stock one. The steps this worker sends must work on forms of
// LinkedIn's shape, stay inside the pages it declares, save nothing before the person approves
// exactly that call (approval-gate with receipts standing in), save only when the form shows
// exactly what the person approved right before Save, and stop at LinkedIn's security check.
import assert from "node:assert/strict";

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
import { afterAll, onTestFinished, test } from "vitest";
import { CONTRACT, register, run, signIn } from "web-sessions/contracts";
import { signInResultsLayer } from "web-sessions/testing";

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
import { functions } from "../src/functions.ts";
import { Vanities } from "../src/profile.ts";
import { settings } from "../src/settings.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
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
 * One engine: LinkedIn's functions, web-sessions' own and approval-gate's receipts, on a test layer named `name`, beside a second named `connect` for the person's account manager. Engines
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
      functions,
      serve(runLive, registerLive, signInLive, gate.consume, engineInfo(true))
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          browser.layer,
          sessions,
          // Below web-sessions' floor of one second, to keep the tests quick; the worker never is.
          paceWith(0),
          signInResultsLayer,
          kitSettings.of(kitDefaults),
          // As shipped: Connect manages accounts, and no site is pinned to another worker.
          Layer.succeed(Operator)({
            handOver: {},
            managers: ["connect"],
            owners: {},
          }),
          settings.of({ pace_ms: 250, save_wait_ms: 2000 }),
          Vanities.layer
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
    assert.deepEqual(registered, { contract: CONTRACT, site: "linkedin" });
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
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

/** Who sees a change to the profile's own fields, as every such call states it. */
const SEEN = { audience: PROFILE_AUDIENCE } as const;

type Changed = typeof setHeadline.output.Type;

/**
 * A change as the person makes it: its preview saves nothing (`check` runs in between, on the
 * profile as it was), the person allows exactly the save in approval-gate, and the save, with the
 * same input, saves it, spending that allow. What the preview showed comes back with it.
 */
const approved =
  <I, E, E2>(
    preview: FunctionSpec<I, Changed, E>,
    save: FunctionSpec<I, Changed, E2>
  ) =>
  (input: I, check?: () => void) =>
    Effect.gen(function* twice() {
      const first = yield* call(preview, input);
      assert.equal(first.status, "preview", first.change);
      check?.();
      gate.allow(save, input, SESSION);
      const second = yield* call(save, input, fromSession);
      assert.equal(second.status, "saved", second.change);
      assert.equal(second.change, first.change);
      return { ...second, shown: first.shown ?? {} };
    });

type RunInput = typeof run.input.Type;
type Step = RunInput["steps"][number];

/** The saves web-sessions was asked to run: writes carrying an approval. */
const savesOf = (runs: readonly RunInput[]) =>
  runs.filter((r) => r.intent !== "read" && r.intent.approval !== undefined);

/**
 * A save's steps as web-sessions requires them: every acting step before Save marked prepares,
 * Save the one commit, and the preview naming what is published right before it. Returns that
 * preview.
 */
const committedAsAgreed = (steps: readonly Step[]) => {
  const commit = steps.findIndex((s) => "commits" in s && s.commits);
  assert.ok(commit > 0, "a step commits");
  assert.equal(steps.filter((s) => "commits" in s && s.commits).length, 1);
  const before = steps.slice(0, commit);
  for (const step of before) {
    if (
      step.do === "click" ||
      step.do === "fill" ||
      step.do === "choose" ||
      step.do === "press"
    ) {
      assert.equal(step.prepares, true, JSON.stringify(step));
    }
  }
  const terms = steps[commit - 1];
  assert.equal(terms?.do, "preview", "the preview is right before Save");
  return terms?.do === "preview" ? terms : undefined;
};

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

test("reads the stand-in's profile, its lists and their ids, through LinkedIn's own pages", async () => {
  const e = engine();
  await e.connected();
  const profile = ok(await e.go(call(getProfile, {})));
  assert.equal(profile.account, "personal");
  assert.equal(profile.profile, "example-person-000");
  assert.equal(profile.name, "Example Person");
  assert.equal(profile.headline, "Engineer at Acme");
  assert.equal(profile.about, "I build things.");
  // No card says so: that the person is not open to work is nothing the page says.
  assert.deepEqual(profile.not_read, ["open_to_work"]);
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

/** The profile as LinkedIn's new page shows it, with what the test adds to it. */
const onNewPage = async (shown: NonNullable<typeof site.mode.newPage>) => {
  const e = engine();
  await e.connected();
  site.mode.newPage = shown;
  onTestFinished(() => {
    site.mode.newPage = undefined;
  });
  return ok(await e.go(call(getProfile, {})));
};

test("reads the new page LinkedIn serves some accounts, and says what it could not read there", async () => {
  const profile = await onNewPage({ pronouns: "They/Them" });
  assert.equal(profile.name, "Example Person");
  assert.equal(profile.headline, "Engineer at Acme");
  assert.equal(profile.about, "I build things.");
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
  assert.deepEqual(profile.not_read, ["open_to_work", "featured"]);
  assert.ok(!("open_to_work" in profile) && !("featured" in profile));
  assert.deepEqual(profile.possibly_more, [
    "experience",
    "education",
    "skills",
  ]);
});

test("on the new page an About that is not drawn is not read, a place is never given as dates, and grouped roles keep what is theirs", async () => {
  const later = await onNewPage({
    about: "later",
    grouped: [
      { id: 31, title: "Lead" },
      { id: 32, title: "Intern" },
    ],
    undated: true,
  });
  assert.ok(!("about" in later));
  assert.deepEqual(later.not_read, ["about", "open_to_work", "featured"]);
  assert.deepEqual(later.experience, [
    { company: "Acme · Full-time", dates: null, id: "12", title: "Engineer" },
    { company: null, dates: "2017 - 2019", id: "31", title: "Lead" },
    { company: null, dates: "2017 - 2019", id: "32", title: "Intern" },
  ]);
  const marked = await onNewPage({ about: "marked" });
  assert.equal(marked.about, "I build things.");
});

test("sets the headline and the about section on the stand-in's forms, holding Save to the text typed", async () => {
  const e = engine();
  await e.connected();
  const seen = ok(
    await e.go(
      Effect.gen(function* flow() {
        const headline = yield* approved(previewSetHeadline, setHeadline)(
          { ...SEEN, headline: "Staff Engineer at Acme" },
          () => {
            assert.equal(site.profile.headline, "Engineer at Acme");
          }
        );
        yield* approved(previewSetAbout, setAbout)(
          { ...SEEN, about: "Now I build bigger things." },
          () => {
            assert.equal(site.profile.about, "I build things.");
          }
        );
        return headline;
      })
    )
  );
  assert.deepEqual(seen.shown, { headline: "Staff Engineer at Acme" });
  assert.equal(
    seen.change,
    `Set the LinkedIn headline to "Staff Engineer at Acme", seen by ${PROFILE_AUDIENCE}`
  );
  assert.equal(site.profile.headline, "Staff Engineer at Acme");
  assert.equal(site.profile.about, "Now I build bigger things.");
  // The save went the new way: an approved write, off the old path, with Save its one commit.
  const [save] = savesOf(e.runs);
  assert.ok(save !== undefined && save.intent !== "read");
  const terms = committedAsAgreed(save.steps);
  assert.deepEqual(terms?.published, { content: ["headline"] });
  assert.deepEqual(Object.values(terms?.fields ?? {}), [
    {
      css: 'textarea[id*="profileEditFormElement"][id$="-headline"]',
      prop: "value",
    },
  ]);
});

test("adds, edits and removes a role, ticking 'currently working' only as needed, and switching off the share LinkedIn's form starts with", async () => {
  const e = engine();
  await e.connected();
  const seen = ok(
    await e.go(
      Effect.gen(function* flow() {
        const add = yield* approved(
          previewAddExperience,
          addExperience
        )({
          company: "Initech",
          employment_type: "contract",
          end: { month: 6, year: 2019 },
          location: "Springfield",
          location_type: "remote",
          share_with_network: false,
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
          ...SEEN,
          end: "present",
          id,
          title: "Senior Consultant",
        });
        const after = { ...site.profile.roles.get(id) };
        const removed = yield* approved(
          previewRemoveExperience,
          removeExperience
        )({ ...SEEN, id, title: "Senior Consultant" });
        return { add, added, after, edited, id, removed, shared };
      })
    )
  );
  assert.ok(
    seen.add.change.endsWith(", not shared with the person's network"),
    seen.add.change
  );
  // The share switch is who is told: read live right before Save, off as the call asked.
  assert.deepEqual(seen.add.shown, {
    company: "Initech",
    end_month: "6",
    end_year: "2019",
    location: "Springfield",
    share: "false",
    start_month: "2",
    start_year: "2018",
    title: "Consultant",
  });
  const [addSave] = savesOf(e.runs);
  assert.deepEqual(
    committedAsAgreed(addSave?.steps ?? [])?.published?.audience,
    "share"
  );
  assert.equal(seen.shared, false, "the share switch was switched off");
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
    `Change the LinkedIn role "Consultant at Initech" (id ${seen.id}): end present and title "Senior Consultant", seen by ${PROFILE_AUDIENCE}`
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
    `Remove the role "Senior Consultant" (id ${seen.id}) from the LinkedIn profile, seen by ${PROFILE_AUDIENCE}`
  );
  assert.deepEqual(seen.removed.shown, { title: "Senior Consultant" });
  assert.equal(site.profile.roles.has(seen.id), false);
  assert.equal(site.profile.roles.has("12"), true, "only that role went");
});

test("adds a school shared with the network as asked, edits and removes it; adds and removes a skill", async () => {
  const e = engine();
  await e.connected();
  const seen = ok(
    await e.go(
      Effect.gen(function* flow() {
        const add = yield* approved(
          previewAddEducation,
          addEducation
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
          ...SEEN,
          grade: "Example grade",
          id: school,
        });
        const after = { ...site.profile.schools.get(school) };
        const removed = yield* approved(
          previewRemoveEducation,
          removeEducation
        )({ ...SEEN, id: school, school: "Example University" });
        yield* approved(
          previewAddSkill,
          addSkill
        )({ ...SEEN, name: "TypeScript" });
        const skill =
          [...site.profile.skills].find(([, s]) => s === "TypeScript")?.[0] ??
          "";
        assert.notEqual(skill, "");
        yield* approved(
          previewRemoveSkill,
          removeSkill
        )({ ...SEEN, id: skill, name: "TypeScript" });
        return { add, added, after, edited, removed, school, shared, skill };
      })
    )
  );
  assert.ok(
    seen.add.change.endsWith(", shared with the person's network"),
    seen.add.change
  );
  assert.equal(seen.add.shown.share, "true");
  assert.equal(seen.shared, true, "the share switch was left on, as asked");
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
    `Change the LinkedIn education "Example University" (id ${seen.school}): grade "Example grade", seen by ${PROFILE_AUDIENCE}`
  );
  assert.equal(seen.after.grade, "Example grade");
  assert.equal(seen.after.degree, "BSc", "a field not named stays as it was");
  assert.equal(
    seen.removed.change,
    `Remove the education "Example University" (id ${seen.school}) from the LinkedIn profile, seen by ${PROFILE_AUDIENCE}`
  );
  assert.equal(site.profile.schools.has(seen.school), false);
  assert.equal(site.profile.schools.has("77"), true, "only that school went");
  assert.equal(site.profile.skills.has(seen.skill), false);
});

test("the share switch LinkedIn's form starts with on is read live: its markup still says on once it is switched off", async () => {
  const e = engine();
  await e.connected();
  const read = ok(
    await e.go(
      asWorker(
        call(run, {
          account: "personal",
          intent: { write: "Read the share switch" },
          site: "linkedin",
          steps: [
            {
              do: "go",
              path: "/in/example-person-000/edit/forms/education/new/",
            },
            {
              do: "click",
              prepares: true,
              target: {
                css: 'input[id*="profileEditFormElement"][id$="-shareWithNetwork"]',
              },
            },
            {
              as: "share",
              do: "preview",
              fields: {
                attr: {
                  attr: "checked",
                  css: 'input[id$="-shareWithNetwork"]',
                },
                now: { css: 'input[id$="-shareWithNetwork"]', prop: "checked" },
              },
            },
            {
              commits: true,
              do: "click",
              target: {
                css: '.artdeco-modal button[data-view-name="profile-form-save"]',
              },
            },
          ],
        }),
        "linkedin"
      )
    )
  );
  assert.equal(read.stopped, "preview");
  assert.deepEqual(read.results.share, { attr: "", now: "false" });
});

test("turns open to work on for recruiters only, its choice read as who sees it; turning it off is refused before anything opens", async () => {
  const e = engine();
  await e.connected();
  const on = ok(
    await e.go(
      approved(
        previewSetOpenToWork,
        setOpenToWork
      )({
        open: true,
        visibility: "recruiters_only",
      })
    )
  );
  assert.deepEqual(on.shown, { visibility: "true" });
  const [save] = savesOf(e.runs);
  assert.deepEqual(committedAsAgreed(save?.steps ?? [])?.published, {
    audience: "visibility",
    content: ["visibility"],
  });
  const shown = site.profile.open === null ? null : { ...site.profile.open };
  assert.deepEqual(shown, {
    titles: [],
    visibility: "RECRUITERS_ONLY",
  });
  const before = e.runs.length;
  const opened = e.browser.opened.count;
  gate.allow(setOpenToWork, { open: false }, SESSION);
  const off = ok(
    await e.go(
      Effect.all([
        Effect.flip(call(previewSetOpenToWork, { open: false })),
        Effect.flip(call(setOpenToWork, { open: false }, fromSession)),
      ])
    )
  );
  assert.deepEqual(
    off.map((failure) => failure._tag),
    ["NeedsAnotherRoute", "NeedsAnotherRoute"]
  );
  assert.equal(e.runs.length, before, "nothing reached web-sessions");
  assert.equal(e.browser.opened.count, opened, "no page was opened");
  assert.notEqual(site.profile.open, null);
});

test("features a link and a post, and removes a featured item", async () => {
  const e = engine();
  await e.connected();
  const post = ok(
    await e.go(
      Effect.gen(function* flow() {
        const link = yield* approved(
          previewAddFeatured,
          addFeatured
        )({
          ...SEEN,
          item: {
            kind: "link",
            title: "Slides",
            url: "https://example.com/slides",
          },
        });
        assert.deepEqual(link.shown, {
          title: "Slides",
          url: "https://example.com/slides",
        });
        const featuredPost = yield* approved(
          previewAddFeatured,
          addFeatured
        )({
          ...SEEN,
          item: { kind: "post", post: "urn:li:activity:7" },
        });
        yield* approved(
          previewRemoveFeatured,
          removeFeatured
        )({ ...SEEN, id: "3", title: "My talk" });
        return featuredPost;
      })
    )
  );
  assert.deepEqual(post.shown, { post: "urn:li:activity:7" });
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

test("an allowed save meets a form that changed since the preview: NotAsAgreed, and nothing is removed", async () => {
  const e = engine();
  await e.connected();
  const input = { ...SEEN, id: "12", title: "Engineer" };
  const result = await e.go(
    Effect.gen(function* flow() {
      const first = yield* call(previewRemoveExperience, input);
      assert.deepEqual(first.shown, { title: "Engineer" });
      gate.allow(removeExperience, input, SESSION);
      // The role is renamed elsewhere between the preview and the save.
      const role = site.profile.roles.get("12");
      assert.ok(role !== undefined);
      role.title = "Renamed elsewhere";
      return yield* call(removeExperience, input, fromSession);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const role = site.profile.roles.get("12");
          if (role !== undefined) {
            role.title = "Engineer";
          }
        })
      )
    )
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(failure?._tag, "NotAsAgreed");
  assert.equal(site.profile.roles.has("12"), true, "nothing was removed");
  // The save ran up to its preview, which read another name, and pressed nothing after it.
  assert.equal(savesOf(e.runs).length, 1);
});

test("a preview whose form shows another entry than the one named is NotAsAgreed before the person is asked", async () => {
  const e = engine();
  await e.connected();
  const result = await e.go(
    call(previewRemoveExperience, { ...SEEN, id: "12", title: "Not this one" })
  );
  const failure = result._tag === "Failure" ? result.failure : undefined;
  assert.equal(failure?._tag, "NotAsAgreed");
  assert.equal(site.profile.roles.has("12"), true);
});

test("an allow for one headline never saves another", async () => {
  const e = engine();
  await e.connected();
  const before = site.profile.headline;
  const result = await e.go(
    Effect.gen(function* flow() {
      yield* call(previewSetHeadline, { ...SEEN, headline: "Approved" });
      gate.allow(setHeadline, { ...SEEN, headline: "Approved" }, SESSION);
      return yield* call(
        setHeadline,
        { ...SEEN, headline: "Something else" },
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

test("Save acted and LinkedIn's form stayed open: the headline is read back and saved, an edit that cannot be read back is MaybeDone", async () => {
  const e = engine();
  await e.connected();
  const outcome = ok(
    await e.go(
      Effect.gen(function* flow() {
        site.mode.stuck = true;
        const headline = yield* approved(
          previewSetHeadline,
          setHeadline
        )({
          ...SEEN,
          headline: "Read back after Save",
        });
        const reads = e.runs.filter((r) => r.intent === "read").length;
        const edit = { ...SEEN, description: "Saved, maybe", id: "12" };
        yield* call(previewEditExperience, edit);
        gate.allow(editExperience, edit, SESSION);
        const maybe = yield* Effect.flip(
          call(editExperience, edit, fromSession)
        );
        return { headline, maybe, reads };
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            site.mode.stuck = false;
          })
        )
      )
    )
  );
  assert.equal(outcome.headline.status, "saved");
  assert.equal(site.profile.headline, "Read back after Save");
  // The profile was read after the save failed past Save: that read is what says it saved.
  const [headlineSave] = savesOf(e.runs);
  assert.ok(headlineSave !== undefined);
  const afterSave = e.runs.slice(e.runs.indexOf(headlineSave) + 1);
  assert.ok(
    afterSave.some(
      (r) =>
        r.intent === "read" &&
        r.steps.some((s) => s.do === "read" && s.as === "top")
    ),
    "the profile was read back"
  );
  assert.ok(outcome.reads > 0);
  assert.equal(outcome.maybe._tag, "MaybeDone");
  const [, editSave] = savesOf(e.runs);
  const commit =
    (editSave?.steps ?? []).findIndex((s) => "commits" in s && s.commits) + 1;
  assert.equal(
    outcome.maybe._tag === "MaybeDone" ? outcome.maybe.committed : 0,
    commit
  );
  assert.equal(
    outcome.maybe._tag === "MaybeDone" ? outcome.maybe.step : 0,
    commit + 1,
    "the wait for LinkedIn to close the form, after Save"
  );
  assert.equal(
    site.profile.roles.get("12")?.description,
    "Saved, maybe",
    "it was saved: MaybeDone says it may be"
  );
});

const HELD = { ...SEEN, headline: "Held headline" };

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
    what: "the same input sent again after its preview, with no allow",
  },
  {
    mode: "person_allows",
    reason: "not_through_harness",
    what: "the person's allow, with the save made outside the harness's session",
  },
];

for (const { mode, options, reason, what } of UNALLOWED) {
  test(`a save is refused with NeedsPersonApproval, and nothing is saved: ${what}`, async () => {
    gate.clear();
    const e = engine();
    await e.connected();
    const before = site.profile.headline;
    const result = await e.go(
      Effect.gen(function* flow() {
        const first = yield* call(previewSetHeadline, HELD);
        assert.equal(first.status, "preview");
        if (mode !== undefined) {
          gate.decide(mode, SESSION, setHeadline.id, HELD);
        }
        return yield* call(setHeadline, HELD, options);
      })
    );
    const failure = result._tag === "Failure" ? result.failure : undefined;
    assert.equal(failure?._tag, "NeedsPersonApproval");
    assert.equal(
      failure?._tag === "NeedsPersonApproval" ? failure.reason : "",
      reason
    );
    assert.equal(site.profile.headline, before);
    // Only the preview's run reached web-sessions as a write, and it stops before Save.
    const written = e.runs.filter((r) => r.intent !== "read");
    assert.equal(written.length, 1);
    assert.equal(savesOf(e.runs).length, 0);
  });
}

test("a form's hidden CSRF token and the page's CSRF meta tag read [withheld]; the worker needs neither, and saves still post the token", async () => {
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

test("only the linkedin worker may act on LinkedIn in web-sessions", async () => {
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

test("LinkedIn's security check stops the run with NeedsPerson before anything is changed", async () => {
  const e = engine();
  await e.connected();
  const before = site.profile.headline;
  const result = await e.go(
    Effect.gen(function* flow() {
      site.mode.checkpoint = true;
      return yield* call(previewSetHeadline, {
        ...SEEN,
        headline: "Should not land",
      });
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

test("LinkedIn's captcha is NeedsPerson captcha", async () => {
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

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  await site.close();
});
