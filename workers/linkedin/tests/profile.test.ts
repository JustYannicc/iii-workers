import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { Effect } from "effect";
import type { Schema } from "effect";
import { call, waitFor } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { describeId } from "person-approval/contract";
import type { GateStandIn } from "person-approval/testing";
import { acts } from "web-sessions/contracts";
import {
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
  SiteUnavailable,
  TooFast,
} from "web-sessions/site";

import {
  addEducation,
  addEducationByForm,
  addExperience,
  addExperienceByForm,
  addFeatured,
  addReaction,
  applyJob,
  changeAccount,
  createComment,
  createPost,
  endorse,
  followMember,
  getPerson,
  inviteConnection,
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
  readFeed,
  searchJobs,
  sendMessage,
  setPhoto,
  addSkill,
  describeAddEducation,
  describeAddExperience,
  describeEditEducation,
  describeRemoveExperience,
  describeSetAbout,
  describeSetHeadline,
  describeSetOpenToWork,
  editEducation,
  editExperience,
  getProfile,
  NeedsAnotherRoute,
  NeedsPersonApproval,
  removeEducation,
  removeExperience,
  removeFeatured,
  removeSkill,
  setAbout,
  setHeadline,
  setOpenToWork,
} from "../src/contracts.ts";
import { EDUCATION, EXPERIENCE, FEATURED, SHARE, SKILL } from "../src/pages.ts";
import {
  atPreview,
  fromSession,
  harness,
  PROFILE_LINK,
  saves,
  SESSION,
  writes,
} from "./harness.ts";
import type { RunInput, plain as plainAnswer } from "./harness.ts";

const failure = <E>(
  result:
    | { readonly _tag: "Success"; readonly success: unknown }
    | { readonly _tag: "Failure"; readonly failure: E }
): E | undefined => {
  assert.equal(result._tag, "Failure", "expected the call to fail");
  return result._tag === "Failure" ? result.failure : undefined;
};
const success = <A>(
  result:
    | { readonly _tag: "Success"; readonly success: A }
    | { readonly _tag: "Failure"; readonly failure: unknown }
): A => {
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && JSON.stringify(result.failure))
  );
  return result.success;
};
/** Why a save was refused for want of the person's approval: its failure's `reason`. */
const refusedFor = (
  result:
    | { readonly _tag: "Success"; readonly success: unknown }
    | { readonly _tag: "Failure"; readonly failure: unknown }
) => {
  const got = failure(result);
  assert.ok(got instanceof NeedsPersonApproval, JSON.stringify(got));
  return got.reason;
};
/** The one run asked for, which must be there. */
const only = (r: RunInput | undefined): RunInput => {
  assert.ok(r !== undefined, "web-sessions was asked for that run");
  return r;
};
const paths = (r: RunInput) =>
  r.steps.flatMap((s) => (s.do === "go" ? [s.path] : []));

/** web-sessions reading a form: the values given, under `form`. */
/** web-sessions reading a form: each field asked for, by its selector. */
const formShows =
  (byCss: Readonly<Record<string, string | null>>) =>
  (input: RunInput, plain: typeof plainAnswer) => {
    const read = input.steps.find((s) => s.do === "read" && s.as === "form");
    return input.intent === "read" && read?.do === "read"
      ? Effect.succeed({
          account: "personal",
          results: {
            form: Object.fromEntries(
              Object.entries(read.fields).map(([k, f]) => [
                k,
                byCss[f.css] ?? null,
              ])
            ),
          },
        })
      : plain(input);
  };

/** web-sessions reading pages: what each read step finds, by its `as`. */
const pagesShow =
  (found: Readonly<Record<string, Schema.Json>>) => (input: RunInput) =>
    Effect.succeed({
      account: "personal",
      results: Object.fromEntries(
        input.steps.flatMap((s) =>
          s.do === "read" && found[s.as] !== undefined
            ? [[s.as, found[s.as] ?? null]]
            : []
        )
      ),
    });

await test("reads the profile: its address once, then the top and every list in one run", async () => {
  const h = harness(
    pagesShow({
      education: [
        {
          edit: "/in/example-person-000/edit/forms/education/77/",
          first: "Example University",
          second: "MSc, Computer Science",
          third: "2014 – 2016",
        },
      ],
      experience: [
        {
          edit: "/in/example-person-000/edit/forms/position/12/?x=1",
          first: "Engineer",
          second: "Acme · Full-time",
          third: "Jan 2020 - Present",
        },
        { edit: null, first: "Intern", second: "Initech", third: "2019" },
      ],
      featured: [],
      skills: [
        {
          edit: "/in/example-person-000/edit/forms/skills/5/",
          first: "Effect",
          second: null,
          third: null,
        },
      ],
      top: {
        about: "I build things.",
        details: "Recruiters only",
        headline: "Engineer at Acme",
        name: "Example Person",
        open: "profile-card-open-to-work",
        titles: "Staff Engineer",
        link: "https://www.linkedin.com/in/example-person-000/",
      },
    })
  );
  const profile = success(await h.go(call(getProfile, {})));
  assert.deepEqual(h.runs.map(paths), [
    ["/in/me/"],
    [
      "/in/example-person-000/details/experience/",
      "/in/example-person-000/details/education/",
      "/in/example-person-000/details/skills/",
      "/in/example-person-000/details/featured/",
    ],
  ]);
  assert.ok(h.runs.every((r) => r.intent === "read"));
  assert.equal(profile.profile, "example-person-000");
  assert.equal(profile.headline, "Engineer at Acme");
  assert.deepEqual(profile.open_to_work, {
    details: "Recruiters only",
    open: true,
    titles: "Staff Engineer",
  });
  assert.deepEqual(profile.experience, [
    {
      company: "Acme · Full-time",
      dates: "Jan 2020 - Present",
      id: "12",
      title: "Engineer",
    },
    { company: "Initech", dates: "2019", id: null, title: "Intern" },
  ]);
  assert.deepEqual(profile.skills, [{ id: "5", name: "Effect" }]);
  assert.equal(profile.education?.[0]?.id, "77");
  // Each section has a page of its own: reading is going and reading, never a click.
  for (const r of h.runs) {
    assert.equal(r.intent, "read");
    assert.deepEqual(
      [...new Set(r.steps.map((step) => step.do))],
      ["go", "read"]
    );
  }
  // Nothing the profile says goes on the wide event.
  assert.equal(JSON.stringify(h.events).includes("I build things"), false);
});

const blankTop = {
  about: null,
  details: null,
  headline: null,
  link: PROFILE_LINK,
  name: null,
  open: null,
  titles: null,
};

await test("reads only the lists asked for, the top from /in/me/, and learns the address once", async () => {
  const h = harness(pagesShow({ skills: [], top: blankTop }));
  const both = success(
    await h.go(
      Effect.zip(
        call(getProfile, { sections: ["skills"] }),
        call(getProfile, { sections: [] })
      )
    )
  );
  assert.deepEqual(both[0].open_to_work, {
    details: null,
    open: false,
    titles: null,
  });
  assert.equal(both[0].experience, undefined);
  assert.deepEqual(both[0].skills, []);
  assert.equal(both[1].skills, undefined);
  assert.deepEqual(h.runs.map(paths), [
    ["/in/me/"],
    ["/in/example-person-000/details/skills/"],
    ["/in/me/"],
  ]);
});

await test("with the address known, the top and the lists are one run", async () => {
  const h = harness(
    pagesShow({ me: { link: PROFILE_LINK }, skills: [], top: blankTop })
  );
  success(
    await h.go(
      Effect.andThen(
        call(previewSetHeadline, { headline: "x" }),
        call(getProfile, { sections: ["skills"] })
      )
    )
  );
  assert.deepEqual(h.runs.map(paths).at(-1), [
    "/in/me/",
    "/in/example-person-000/details/skills/",
  ]);
});

await test("sets the headline in two calls: its preview, which saves nothing and asks no approval, then the save on the person's allow of exactly that call, once", async () => {
  const h = harness(undefined, { save_wait_ms: 9000 });
  const sentence = 'Set the LinkedIn headline to "Staff Engineer at Acme"';
  const input = { account: "personal", headline: "Staff Engineer at Acme" };
  // The preview is no save: it needs neither the harness's session nor an allow.
  const first = success(await h.go(call(previewSetHeadline, input)));
  assert.equal(first.status, "preview");
  assert.equal(first.change, sentence);
  assert.deepEqual(first.shown, { headline: null });
  assert.deepEqual(h.gate.asked, [], "the preview asked the gate nothing");
  const [as, digest] = Object.entries(first.previews ?? {})[0] ?? [];
  assert.match(as ?? "", /^change_[0-9a-f]{40}$/u);
  const headline = {
    css: 'textarea[id*="profileEditFormElement"][id$="-headline"]',
  };
  // The preview comes before anything acts: the form is read, then filled and saved.
  const steps = [
    { do: "go", path: "/in/example-person-000/edit/intro/" },
    { do: "wait", target: headline, timeout_ms: 9000 },
    { as, do: "preview", fields: { headline } },
    { do: "fill", target: headline, value: "Staff Engineer at Acme" },
    {
      do: "click",
      target: {
        css: '.artdeco-modal button[data-view-name="profile-form-save"]',
      },
    },
    {
      do: "wait",
      gone: true,
      target: { css: ".artdeco-modal" },
      timeout_ms: 9000,
    },
  ];
  assert.deepEqual(writes(h.runs), [
    {
      account: "personal",
      intent: { legacy: true, write: sentence },
      site: "linkedin",
      steps,
    },
  ]);
  assert.equal(saves(h.runs).length, 0, "the first call saves nothing");
  const again = { ...input, approved: first.previews ?? {} };
  // The previews alone are not the person's allow: refused, and nothing is sent to web-sessions.
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setHeadline, again, fromSession))),
    "not_allowed"
  );
  assert.equal(h.runs.length, sent, "nothing was sent to web-sessions");
  h.gate.allow(setHeadline, again, SESSION);
  const second = success(await h.go(call(setHeadline, again, fromSession)));
  assert.deepEqual(second, {
    account: "personal",
    change: sentence,
    status: "saved",
  });
  assert.deepEqual(saves(h.runs), [
    {
      account: "personal",
      intent: {
        approved: { [as ?? ""]: digest },
        legacy: true,
        write: sentence,
      },
      site: "linkedin",
      steps,
    },
  ]);
  // The allow is spent once: the same call again is refused, and nothing more is sent.
  assert.equal(
    refusedFor(await h.go(call(setHeadline, again, fromSession))),
    "allow_used"
  );
  assert.equal(saves(h.runs).length, 1);
  // The person's text is in the sentence for web-sessions, never on this worker's wide event.
  const own = h.events.filter((e) =>
    String(e.action).startsWith("linkedin::profile::set-headline")
  );
  assert.equal(own.length, 4);
  assert.equal(JSON.stringify(own).includes("Staff Engineer"), false);
});

await test("a form that no longer shows what the person approved is NotAsAgreed, and nothing is saved", async () => {
  let shown = { headline: "Engineer at Acme" };
  const h = harness((input, plain) => atPreview(input, shown) ?? plain(input));
  const first = success(
    await h.go(call(previewSetHeadline, { headline: "x" }))
  );
  assert.deepEqual(first.shown, { headline: "Engineer at Acme" });
  const again = { approved: first.previews ?? {}, headline: "x" };
  h.gate.allow(setHeadline, again, SESSION);
  shown = { headline: "Changed elsewhere" };
  const got = failure(await h.go(call(setHeadline, again, fromSession)));
  assert.ok(got instanceof NotAsAgreed);
});

await test("an allow for one change never saves another", async () => {
  const h = harness();
  const first = success(
    await h.go(call(previewSetHeadline, { headline: "x" }))
  );
  const approved = first.previews ?? {};
  h.gate.allow(setHeadline, { approved, headline: "x" }, SESSION);
  // Another headline, with the same previews: not what the person allowed.
  assert.equal(
    refusedFor(
      await h.go(call(setHeadline, { approved, headline: "y" }, fromSession))
    ),
    "arguments_changed"
  );
  // Another function altogether.
  assert.equal(
    refusedFor(
      await h.go(call(setAbout, { about: "x", approved }, fromSession))
    ),
    "not_allowed"
  );
  assert.equal(saves(h.runs).length, 0, "nothing was sent to save");
  assert.equal(h.gate.size, 1, "the allow for x is still unspent");
});

// Every way approval-gate lets a call through without a person's allow of it: none leaves a receipt.
for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
  // oxlint-disable-next-line no-await-in-loop -- each case reads its own stand-in's runs, one at a time.
  await test(`a save the gate let through by ${mode} has no allow, and is refused with nothing sent`, async () => {
    const h = harness();
    const first = success(
      await h.go(call(previewSetHeadline, { headline: "x" }))
    );
    const again = { approved: first.previews ?? {}, headline: "x" };
    h.gate.decide(mode, SESSION, setHeadline.id, again);
    const sent = h.runs.length;
    assert.equal(
      refusedFor(await h.go(call(setHeadline, again, fromSession))),
      "not_allowed"
    );
    assert.equal(h.runs.length, sent);
  });
}

await test("a save called by another worker is refused, even with the harness's session stamp and the person's allow", async () => {
  const h = harness(undefined, { caller: "another-worker" });
  const first = success(
    await h.go(call(previewSetHeadline, { headline: "x" }))
  );
  const again = { approved: first.previews ?? {}, headline: "x" };
  h.gate.allow(setHeadline, again, SESSION);
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setHeadline, again, fromSession))),
    "not_through_harness"
  );
  assert.equal(h.runs.length, sent);
  assert.equal(h.gate.size, 1, "the allow is still there");
});

await test("an About longer than approval-gate's card shows is refused, and nothing is sent", async () => {
  const h = harness();
  const about = "x".repeat(257);
  const first = success(await h.go(call(previewSetAbout, { about })));
  assert.equal(first.status, "preview");
  const again = { about, approved: first.previews ?? {} };
  h.gate.allow(setAbout, again, SESSION);
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setAbout, again, fromSession))),
    "not_shown_in_full"
  );
  assert.equal(h.runs.length, sent);
});

await test("the describe functions say in one line what a held call would do, from its input alone", async () => {
  const h = harness();
  const approved = { [`change_${"0".repeat(40)}`]: "a".repeat(64) };
  const lines = success(
    await h.go(
      Effect.all([
        call(describeSetHeadline, {
          arguments: { approved, headline: "Staff" },
        }),
        call(describeSetAbout, {
          arguments: { about: "Hi.", account: "work", approved },
        }),
        call(describeRemoveExperience, { arguments: { approved, id: "12" } }),
        call(describeEditEducation, {
          arguments: { approved, grade: "Example grade", id: "77" },
        }),
        call(describeSetOpenToWork, {
          arguments: {
            approved,
            open: true,
            titles: ["Staff Engineer"],
            visibility: "recruiters_only",
          },
        }),
      ])
    )
  );
  assert.deepEqual(
    lines.map((l) => l.summary),
    [
      'Save on the LinkedIn profile of the default account: set the headline to "Staff"',
      'Save on the LinkedIn profile of account "work": set the About section to "Hi."',
      "Save on the LinkedIn profile of the default account: remove the role with id 12",
      'Save on the LinkedIn profile of the default account: change the education with id 77: grade "Example grade"',
      'Save on the LinkedIn profile of the default account: turn Open to work on, seen by recruiters only, adding the roles "Staff Engineer"',
    ]
  );
  assert.equal(h.runs.length, 0, "describing opens no page");
});

await test("sets the about section", async () => {
  const h = harness();
  const out = success(
    await h.go(call(previewSetAbout, { about: "Line one.\nLine two." }))
  );
  assert.equal(
    out.change,
    'Set the LinkedIn About section to "Line one.\\nLine two."'
  );
  assert.deepEqual(paths(only(writes(h.runs)[0])), [
    "/in/example-person-000/edit/about/",
  ]);
});

/** The form path for adding a role or a school, which the worker refuses and serves only for these tests, under ids of its own. */
const byForm = { addsByForm: true } as const;

await test("the worker refuses adding a role or a school with NeedsAnotherRoute, before opening any page or asking approval", async () => {
  const role = {
    company: "Acme",
    end: "present",
    start: { month: 1, year: 2020 },
    title: "Engineer",
  } as const;
  const school = { school: "Example University" } as const;
  // Allowed by the person, from the harness, with nowhere to leave from: still refused, unspent.
  const h = harness(undefined, { engineAddress: false });
  h.gate.allow(addExperience, { ...role, approved: {} }, SESSION);
  h.gate.allow(addEducation, { ...school, approved: {} }, SESSION);
  const results = await Promise.all([
    h.go(call(addExperience, role)),
    h.go(call(addEducation, school)),
    h.go(call(addExperience, { ...role, approved: {} }, fromSession)),
    h.go(call(addEducation, { ...school, approved: {} }, fromSession)),
  ]);
  for (const result of results) {
    const got = failure(result);
    assert.ok(got instanceof NeedsAnotherRoute, JSON.stringify(got));
    assert.equal(got.route, "LinkedIn's own app, by the person");
    assert.equal(
      got.reason,
      "web-sessions cannot read a switch's live state, so whether the entry is shared with the person's network cannot be verified"
    );
  }
  assert.equal(h.runs.length, 0, "no page was opened");
  assert.equal(h.gate.size, 2, "no approval was asked for or spent");
  for (const id of [addExperience.id, addEducation.id]) {
    const own = h.events.filter((event) => event.action === id);
    assert.equal(own.length, 2, id);
    assert.ok(
      own.every((event) => event.refused === addExperience.refuses),
      id
    );
  }
});

await test("adds a role: reads whether the form ticks 'currently working', and unticks it for an end date", async () => {
  const h = harness(formShows({ [EXPERIENCE.current]: "" }), byForm);
  const out = success(
    await h.go(
      call(previewAddExperienceByForm, {
        company: "Acme",
        employment_type: "full_time",
        end: { month: 3, year: 2025 },
        location: "Springfield",
        location_type: "hybrid",
        start: { month: 1, year: 2020 },
        title: "Engineer",
      })
    )
  );
  assert.equal(
    out.change,
    'Add the role "Engineer" at "Acme" to the LinkedIn experience, with employment type Full-time, end March 2025, location "Springfield", location type Hybrid and start January 2020, not shared with the person\'s network'
  );
  const [read, write] = h.runs.slice(1);
  assert.deepEqual(paths(only(read)), [
    "/in/example-person-000/edit/forms/position/new/",
  ]);
  const { steps } = only(write);
  assert.ok(
    steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css === EXPERIENCE.current
    )
  );
  assert.ok(steps.some((s) => s.do === "choose" && s.option === "Full-time"));
  assert.ok(
    steps.some(
      (s) =>
        s.do === "choose" &&
        "css" in s.target &&
        s.target.css === EXPERIENCE.endYear &&
        s.option === "2025"
    )
  );
});

await test("adds a current role without touching a box that is already ticked", async () => {
  const h = harness(formShows({ [EXPERIENCE.current]: "" }), byForm);
  success(
    await h.go(
      call(previewAddExperienceByForm, {
        company: "Acme",
        end: "present",
        start: { month: 1, year: 2020 },
        title: "Engineer",
      })
    )
  );
  const write = only(writes(h.runs)[0]);
  assert.equal(
    write.steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css === EXPERIENCE.current
    ),
    false
  );
});

/** Whether a run clicks the share toggle. */
const clicksShare = (r: RunInput) =>
  r.steps.some(
    (s) => s.do === "click" && "css" in s.target && s.target.css === SHARE
  );

const ROLE = {
  company: "Acme",
  end: "present",
  start: { month: 1, year: 2020 },
  title: "Engineer",
} as const;

await test("the form path for adding a role or a school sets LinkedIn's share toggle explicitly: off unless asked, and the sentence says which", async () => {
  // LinkedIn's form starts with the toggle on.
  const on = harness(
    formShows({ [EXPERIENCE.current]: "", [SHARE]: "" }),
    byForm
  );
  const quiet = success(await on.go(call(previewAddExperienceByForm, ROLE)));
  assert.ok(
    quiet.change.endsWith(", not shared with the person's network"),
    quiet.change
  );
  const shared = success(
    await on.go(
      call(previewAddExperienceByForm, { ...ROLE, share_with_network: true })
    )
  );
  assert.ok(
    shared.change.endsWith(", shared with the person's network"),
    shared.change
  );
  const school = success(
    await on.go(
      call(previewAddEducationByForm, {
        school: "Example University",
        start: { year: 2011 },
      })
    )
  );
  assert.ok(
    school.change.endsWith(", not shared with the person's network"),
    school.change
  );
  const [offRole, onRole, offSchool] = writes(on.runs).map(only);
  assert.equal(clicksShare(only(offRole)), true, "switched off");
  assert.equal(clicksShare(only(onRole)), false, "left on, as asked");
  assert.equal(clicksShare(only(offSchool)), true, "switched off");
  // The school's form is read first, for the toggle, as the role's is.
  assert.ok(
    on.runs.some(
      (r) =>
        r.intent === "read" &&
        paths(r).includes("/in/example-person-000/edit/forms/education/new/")
    )
  );
  // The preview reads the toggle, so a form changed after it is NotAsAgreed.
  for (const run of writes(on.runs)) {
    const preview = run.steps.find((s) => s.do === "preview");
    assert.ok(preview?.do === "preview" && "share" in preview.fields);
  }

  // A form that shows it off is switched on only when asked.
  const off = harness(formShows({ [EXPERIENCE.current]: "" }), byForm);
  success(await off.go(call(previewAddExperienceByForm, ROLE)));
  success(
    await off.go(
      call(previewAddExperienceByForm, { ...ROLE, share_with_network: true })
    )
  );
  const [stays, turned] = writes(off.runs).map(only);
  assert.equal(clicksShare(only(stays)), false, "left off");
  assert.equal(clicksShare(only(turned)), true, "switched on, as asked");

  const lines = success(
    await on.go(
      Effect.all([
        call(describeAddExperience, { arguments: ROLE }),
        call(describeAddEducation, {
          arguments: { school: "Example University", share_with_network: true },
        }),
      ])
    )
  );
  assert.deepEqual(
    lines.map((l) => l.summary),
    [
      'Preview, saving nothing, on the LinkedIn profile of the default account: add the role "Engineer" at "Acme", with end present and start January 2020, not shared with the person\'s network',
      'Preview, saving nothing, on the LinkedIn profile of the default account: add the school "Example University", shared with the person\'s network',
    ]
  );
});

await test("edits a role: names it as its form shows it and changes only the fields given", async () => {
  const h = harness(
    formShows({ [EXPERIENCE.company]: "Acme", [EXPERIENCE.title]: "Engineer" })
  );
  const out = success(
    await h.go(
      call(previewEditExperience, {
        end: "present",
        id: "12",
        title: "Staff Engineer",
      })
    )
  );
  assert.equal(
    out.change,
    'Change the LinkedIn role "Engineer at Acme" (id 12): end present and title "Staff Engineer"'
  );
  const write = only(writes(h.runs)[0]);
  assert.deepEqual(paths(write), [
    "/in/example-person-000/edit/forms/position/12/",
  ]);
  const fills = write.steps.filter((s) => s.do === "fill");
  assert.equal(fills.length, 1);
  assert.ok(
    write.steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css === EXPERIENCE.current
    )
  );
});

await test("an edit that names nothing to change is refused before anything runs", async () => {
  const h = harness();
  const result = await h.go(call(previewEditExperience, { id: "12" }));
  assert.equal(result._tag, "Failure");
  assert.equal(h.runs.length, 0);
});

await test("removes a role after naming it, through Delete and LinkedIn's confirmation", async () => {
  const h = harness(
    formShows({ [EXPERIENCE.company]: "Acme", [EXPERIENCE.title]: "Engineer" })
  );
  const out = success(await h.go(call(previewRemoveExperience, { id: "12" })));
  assert.equal(
    out.change,
    'Remove the role "Engineer at Acme" (id 12) from the LinkedIn profile'
  );
  const write = only(writes(h.runs)[0]);
  assert.deepEqual(
    write.steps.map((s) => s.do),
    ["go", "wait", "preview", "click", "wait", "click", "wait"]
  );
});

await test("a role whose form shows no name is named by its id", async () => {
  const h = harness(formShows({}));
  const out = success(await h.go(call(previewRemoveExperience, { id: "12" })));
  assert.equal(
    out.change,
    "Remove the role with id 12 from the LinkedIn profile"
  );
});

await test("education: add, edit and remove", async () => {
  const h = harness(
    formShows({ [EDUCATION.school]: "Example University" }),
    byForm
  );
  const added = success(
    await h.go(
      call(previewAddEducationByForm, {
        degree: "BSc",
        end: { year: 2014 },
        school: "Example University",
      })
    )
  );
  assert.equal(
    added.change,
    'Add the school "Example University" to the LinkedIn education, with degree "BSc" and end 2014, not shared with the person\'s network'
  );
  const edited = success(
    await h.go(call(previewEditEducation, { grade: "Example grade", id: "77" }))
  );
  assert.equal(
    edited.change,
    'Change the LinkedIn education "Example University" (id 77): grade "Example grade"'
  );
  const removed = success(
    await h.go(call(previewRemoveEducation, { id: "77" }))
  );
  assert.equal(
    removed.change,
    'Remove the education "Example University" (id 77) from the LinkedIn profile'
  );
  assert.deepEqual(writes(h.runs).map(paths), [
    ["/in/example-person-000/edit/forms/education/new/"],
    ["/in/example-person-000/edit/forms/education/77/"],
    ["/in/example-person-000/edit/forms/education/77/"],
  ]);
});

await test("skills: add takes LinkedIn's suggestion; remove names the skill", async () => {
  const h = harness(formShows({ [SKILL.name]: "Effect" }));
  const added = success(
    await h.go(call(previewAddSkill, { name: "TypeScript" }))
  );
  assert.equal(
    added.change,
    'Add the skill "TypeScript" to the LinkedIn profile'
  );
  const removed = success(await h.go(call(previewRemoveSkill, { id: "5" })));
  assert.equal(
    removed.change,
    'Remove the skill "Effect" (id 5) from the LinkedIn profile'
  );
  const add = only(writes(h.runs)[0]);
  assert.ok(
    add.steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css.includes('role="option"')
    )
  );
});

await test("open to work: on with its visibility and roles, off, and on without a visibility refused", async () => {
  const h = harness();
  const on = success(
    await h.go(
      call(previewSetOpenToWork, {
        open: true,
        titles: ["Staff Engineer"],
        visibility: "recruiters_only",
      })
    )
  );
  assert.equal(
    on.change,
    'Turn Open to work on on the LinkedIn profile, seen by recruiters only, adding the roles "Staff Engineer"'
  );
  const off = success(await h.go(call(previewSetOpenToWork, { open: false })));
  assert.equal(off.change, "Turn Open to work off on the LinkedIn profile");
  const [onRun, offRun] = writes(h.runs);
  assert.ok(
    only(onRun).steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css.includes('value="RECRUITERS_ONLY"')
    )
  );
  assert.ok(
    only(offRun).steps.some(
      (s) =>
        s.do === "click" &&
        "css" in s.target &&
        s.target.css.includes("open-to-work-delete")
    )
  );
  const before = h.runs.length;
  const refused = await h.go(call(previewSetOpenToWork, { open: true }));
  assert.equal(refused._tag, "Failure");
  assert.equal(h.runs.length, before);
});

await test("featured: a link, a post, removing one, and an upload refused naming its route", async () => {
  const h = harness(formShows({ [FEATURED.title]: "My talk" }));
  const link = success(
    await h.go(
      call(previewAddFeatured, {
        item: { kind: "link", title: "Talk", url: "https://example.com/talk" },
      })
    )
  );
  assert.equal(
    link.change,
    'Feature the link https://example.com/talk on the LinkedIn profile, with title "Talk"'
  );
  const post = success(
    await h.go(
      call(previewAddFeatured, {
        item: { kind: "post", post: "urn:li:activity:7" },
      })
    )
  );
  assert.equal(
    post.change,
    "Feature the post urn:li:activity:7 at the top of the LinkedIn profile"
  );
  const removed = success(await h.go(call(previewRemoveFeatured, { id: "3" })));
  assert.equal(
    removed.change,
    'Remove the featured item "My talk" (id 3) from the LinkedIn profile'
  );
  assert.deepEqual(writes(h.runs).map(paths), [
    ["/in/example-person-000/edit/forms/featured/link/new/"],
    ["/feed/update/urn:li:activity:7/"],
    ["/in/example-person-000/edit/forms/featured/3/"],
  ]);
  const before = h.runs.length;
  const media = failure(
    await h.go(
      call(previewAddFeatured, { item: { kind: "media", name: "cv.pdf" } })
    )
  );
  assert.ok(media instanceof NeedsAnotherRoute, JSON.stringify(media));
  assert.equal(media.route, "LinkedIn's own app");
  assert.equal(media.reason, "web-sessions has no step that uploads a file");
  // Its save is refused the same way before it asks: the person's allow is left unspent.
  const upload = {
    approved: { [`change_${"0".repeat(40)}`]: "a".repeat(64) },
    item: { kind: "media", name: "cv.pdf" },
  } as const;
  h.gate.allow(addFeatured, upload, SESSION);
  const saved = failure(await h.go(call(addFeatured, upload, fromSession)));
  assert.ok(saved instanceof NeedsAnotherRoute, JSON.stringify(saved));
  assert.equal(h.gate.size, 1, "the allow is unspent");
  assert.equal(h.runs.length, before, "nothing was sent to web-sessions");
});

/** One change as the tests make it: its preview, its save with `approved`, and the person's allow. */
interface Made {
  readonly preview: () => Effect.Effect<
    typeof setHeadline.output.Type,
    unknown,
    IIIWorker
  >;
  readonly save: (
    approved: Approved,
    options?: typeof fromSession
  ) => Effect.Effect<typeof setHeadline.output.Type, unknown, IIIWorker>;
  /** The person allows exactly the call `save(approved, fromSession)` makes. */
  readonly allow: (gate: GateStandIn, approved: Approved) => void;
}

type Approved = Readonly<Record<string, string>>;

/** A change of `preview` and `save`, with `input`. */
const change = <I, E, E2>(
  preview: FunctionSpec<I, typeof setHeadline.output.Type, E>,
  save: FunctionSpec<
    I & { readonly approved: { readonly [x: string]: string } },
    typeof setHeadline.output.Type,
    E2
  >,
  input: I
): Made => ({
  allow: (gate, approved) => {
    gate.allow(save, { ...input, approved }, SESSION);
  },
  preview: () => call(preview, input),
  save: (approved, options) => call(save, { ...input, approved }, options),
});

/** Every change. */
const EVERY: readonly Made[] = [
  change(previewSetHeadline, setHeadline, { headline: "x" }),
  change(previewSetAbout, setAbout, { about: "x" }),
  change(previewAddExperienceByForm, addExperienceByForm, {
    company: "A",
    end: "present",
    start: { month: 1, year: 2020 },
    title: "T",
  }),
  change(previewEditExperience, editExperience, { id: "12", title: "T" }),
  change(previewRemoveExperience, removeExperience, { id: "12" }),
  change(previewAddEducationByForm, addEducationByForm, { school: "S" }),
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

await test("every change previews before anything acts, is refused with only the previews, and saves on the person's allow of exactly that call", async () => {
  // Each change on its own stand-in.
  await Promise.all(
    EVERY.map(async ({ allow, preview, save }) => {
      const h = harness(formShows({}), byForm);
      const first = success(await h.go(preview()));
      assert.equal(first.status, "preview", first.change);
      assert.equal(saves(h.runs).length, 0, first.change);
      const [write] = writes(h.runs);
      const { steps } = only(write);
      const at = steps.findIndex((step) => step.do === "preview");
      assert.ok(at > 0, `${first.change}: a preview`);
      assert.ok(
        !steps.slice(0, at).some(acts),
        `${first.change}: nothing acts before the preview, fills included`
      );
      assert.ok(
        steps.slice(at + 1).some(acts),
        `${first.change}: what acts follows the preview`
      );
      const approved = first.previews ?? {};
      const sent = h.runs.length;
      assert.equal(
        refusedFor(await h.go(save(approved, fromSession))),
        "not_allowed",
        first.change
      );
      assert.equal(h.runs.length, sent, `${first.change}: nothing sent`);
      allow(h.gate, approved);
      const second = success(await h.go(save(approved, fromSession)));
      assert.equal(second.status, "saved", first.change);
      assert.equal(second.change, first.change);
      assert.deepEqual(only(saves(h.runs)[0]).steps, steps, first.change);
    })
  );
});

await test("every change's save made outside the agent harness's session is refused, with the person's allow there, and nothing is sent", async () => {
  await Promise.all(
    EVERY.map(async ({ allow, preview, save }) => {
      const h = harness(formShows({}), byForm);
      const first = success(await h.go(preview()));
      const approved = first.previews ?? {};
      allow(h.gate, approved);
      const sent = h.runs.length;
      assert.equal(
        refusedFor(await h.go(save(approved))),
        "not_through_harness",
        first.change
      );
      assert.equal(h.runs.length, sent, first.change);
      assert.equal(h.gate.size, 1, `${first.change}: the allow is unspent`);
    })
  );
});

await test("each web-sessions failure comes back typed and is not retried", async () => {
  const cases = [
    new NeedsPerson({
      account: "personal",
      fix: "sign in again",
      site: "linkedin",
      why: "confirm_identity",
    }),
    new NotAllowed({ reason: "not one of the site's paths", site: "linkedin" }),
    new TooFast({ retry_after_ms: 4000, site: "linkedin" }),
    new SiteUnavailable({ reason: "the browser is away", site: "linkedin" }),
  ];
  await Promise.all(
    cases.map(async (sent) => {
      const h = harness((input, plain) =>
        input.intent === "read" ? plain(input) : Effect.fail(sent)
      );
      const got = failure(
        await h.go(call(previewSetHeadline, { headline: "x" }))
      );
      assert.equal(got?._tag, sent._tag);
      assert.equal(writes(h.runs).length, 1, `${sent._tag} was not retried`);
    })
  );
});

await test("a checkpoint while learning the address is NeedsPerson at once, with what to do", async () => {
  const h = harness(() =>
    Effect.fail(
      new NeedsPerson({
        account: "personal",
        fix: "confirm in iii's Browser app",
        site: "linkedin",
        why: "confirm_identity",
      })
    )
  );
  const got = failure(await h.go(call(previewSetHeadline, { headline: "x" })));
  assert.ok(got instanceof NeedsPerson);
  assert.equal(got.why, "confirm_identity");
  assert.equal(h.runs.length, 1);
});

await test("PageChanged comes back and the profile's address is learned again on the next call", async () => {
  let fail = true;
  const h = harness((input, plain) => {
    if (input.intent !== "read" && fail) {
      fail = false;
      return Effect.fail(
        new PageChanged({ expected: "an element", site: "linkedin", step: 2 })
      );
    }
    return plain(input);
  });
  const first = await h.go(
    Effect.zip(
      call(previewSetHeadline, { headline: "x" }).pipe(Effect.flip),
      call(previewSetHeadline, { headline: "y" })
    )
  );
  const [changed] = success(first);
  assert.ok(changed instanceof PageChanged);
  assert.deepEqual(
    h.runs.map((r) => paths(r)[0]),
    [
      "/in/me/",
      "/in/example-person-000/edit/intro/",
      "/in/me/",
      "/in/example-person-000/edit/intro/",
    ]
  );
});

await test("an address that is not a profile is UnexpectedPage, and nothing is written", async () => {
  const h = harness((input) =>
    Effect.succeed({
      account: "personal",
      results: input.intent === "read" ? { me: { link: null } } : {},
    })
  );
  const got = failure(await h.go(call(previewSetHeadline, { headline: "x" })));
  assert.equal(got?._tag, "UnexpectedPage");
  assert.equal(writes(h.runs).length, 0);
});

await test("registers LinkedIn with web-sessions at the pace in the settings, with its trouble pages", async () => {
  const h = harness(undefined, { pace_ms: 8000 });
  success(
    await h.go(waitFor("LinkedIn registered", () => h.registrations.length > 0))
  );
  const [site] = h.registrations;
  assert.equal(site?.id, "linkedin");
  assert.equal(site?.pace_ms, 8000);
  assert.deepEqual(site?.origins, ["https://www.linkedin.com"]);
  assert.deepEqual(site?.endpoints, []);
  assert.ok((site?.trouble?.confirm_identity ?? []).length > 0);
  assert.ok((site?.trouble?.captcha ?? []).length > 0);
});

await test("every change is a send that asks first, its preview only reads; only reading, previewing, describing and what reaches nobody are open to agents", async () => {
  const PAIRS = [
    [previewSetHeadline, setHeadline],
    [previewSetAbout, setAbout],
    [previewEditExperience, editExperience],
    [previewRemoveExperience, removeExperience],
    [previewEditEducation, editEducation],
    [previewRemoveEducation, removeEducation],
    [previewAddSkill, addSkill],
    [previewRemoveSkill, removeSkill],
    [previewSetOpenToWork, setOpenToWork],
    [previewAddFeatured, addFeatured],
    [previewRemoveFeatured, removeFeatured],
  ] as const;
  for (const [preview, save] of PAIRS) {
    assert.equal(preview.id, `${save.id}::preview`);
    assert.equal(preview.readOnly, true, preview.id);
    assert.equal(preview.onBehalf, undefined, preview.id);
    assert.equal(save.readOnly, undefined, save.id);
    assert.equal(save.onBehalf, "sends", save.id);
    assert.equal(save.refuses, undefined, save.id);
    assert.equal(save.approvalDescribe, describeId(save), save.id);
  }
  // iii's rules are told a preview reads and a save writes, for the account.
  assert.deepEqual(previewSetHeadline.guarding?.facts?.({ headline: "x" }), {
    effect: "read",
  });
  assert.deepEqual(
    setHeadline.guarding?.facts?.({
      account: "work",
      approved: {},
      headline: "x",
    }),
    { account: "work", effect: "write" }
  );
  // Adding a role or a school: the send it would be, refusing; its form path, under ids the
  // worker does not serve, asks as every save does and is described by the add's own line.
  for (const [add, viaForm] of [
    [addExperience, addExperienceByForm],
    [addEducation, addEducationByForm],
  ] as const) {
    assert.equal(add.onBehalf, "sends", add.id);
    assert.ok(add.refuses !== undefined, add.id);
    assert.equal(add.approvalDescribe, describeId(add), add.id);
    assert.equal(viaForm.id, `${add.id}-by-form`);
    assert.equal(viaForm.onBehalf, "sends", viaForm.id);
    assert.equal(viaForm.refuses, undefined, viaForm.id);
    // Kept out of default listings: the worker does not serve it.
    const { internal: unlisted } = viaForm;
    assert.equal(unlisted, true, viaForm.id);
    assert.equal(viaForm.approvalDescribe, describeId(add), viaForm.id);
  }
  // What this worker does not do and would reach someone: not offered to agents.
  const SENDS = [
    sendMessage,
    inviteConnection,
    createPost,
    createComment,
    addReaction,
    endorse,
    getPerson,
    followMember,
    applyJob,
    setPhoto,
  ];
  // What this worker does not do and reaches nobody: agents may call it to learn why.
  const OPEN = [readFeed, searchJobs, changeAccount];
  const rules = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const listed = rules.split("\n").filter((l) => l.trim().startsWith("- "));
  assert.deepEqual(
    listed.map((l) => l.trim()),
    [
      '- "!linkedin::on-config-change"',
      "- linkedin::profile::get",
      ...PAIRS.map(([preview]) => `- ${preview.id}`),
      ...[
        setHeadline,
        setAbout,
        addExperience,
        editExperience,
        removeExperience,
        addEducation,
        editEducation,
        removeEducation,
        addSkill,
        removeSkill,
        setOpenToWork,
        addFeatured,
        removeFeatured,
        ...SENDS,
      ].map((fn) => `- ${describeId(fn)}`),
      ...OPEN.map((fn) => `- ${fn.id}`),
    ]
  );
});
