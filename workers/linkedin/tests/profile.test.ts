import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { Effect, Option, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { describeId } from "person-approval/contract";
import { test } from "vitest";
import { acts } from "web-sessions/contracts";
import type { Step } from "web-sessions/site";
import {
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
  SiteUnavailable,
  TooFast,
  UnexpectedPage,
} from "web-sessions/site";

import {
  addEducation,
  addExperience,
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
  MaybeDone,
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
import {
  EDUCATION,
  EXPERIENCE,
  FEATURED,
  POST,
  SHARE,
  SKILL,
} from "../src/pages.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import {
  atPreview,
  formShows,
  fromSession,
  harness,
  PROFILE_LINK,
  saves,
  SESSION,
  writes,
} from "./harness.ts";
import type { plain as plainAnswer, RunInput } from "./harness.ts";

const audience = PROFILE_AUDIENCE;
/** What a change's sentence says of who sees it, where the form does not. */
const SEEN = `, seen by ${PROFILE_AUDIENCE}`;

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

/** Whether a step clicks `css`. */
const clicks = (s: Step, css: string) =>
  s.do === "click" && "css" in s.target && s.target.css === css;

/** The preview of a run, which must have one. */
const previewOf = (r: RunInput) => {
  const step = r.steps.find((s) => s.do === "preview");
  assert.ok(step?.do === "preview", "the run previews");
  return step;
};

/**
 * A write's shape, as web-sessions holds it: exactly one step commits, and it acts; every step
 * that acts before it only prepares; the preview naming what is published is the step right
 * before it; nothing acts after it.
 */
const heldWrite = (r: RunInput, what: string) => {
  const commits = r.steps.flatMap((s, i) =>
    "commits" in s && s.commits ? [i] : []
  );
  assert.equal(commits.length, 1, `${what}: one step commits`);
  const at = commits[0] ?? -1;
  const commit = r.steps[at];
  assert.ok(commit !== undefined && acts(commit), `${what}: the commit acts`);
  for (const step of r.steps.slice(0, at).filter(acts)) {
    assert.ok(
      "prepares" in step && step.prepares,
      `${what}: ${JSON.stringify(step)} prepares`
    );
  }
  const preview = r.steps[at - 1];
  assert.ok(
    preview?.do === "preview",
    `${what}: the preview is right before the commit`
  );
  assert.ok(
    (preview.published?.content.length ?? 0) > 0,
    `${what}: the preview names what is published`
  );
  assert.equal(
    r.steps.slice(at + 1).some(acts),
    false,
    `${what}: nothing acts after the commit`
  );
  assert.equal(
    r.steps.filter((s) => s.do === "preview").length,
    1,
    `${what}: one preview`
  );
  return preview;
};

type Found = Readonly<Record<string, string | null>>;

/** What a read step finds: each field it asks for, null where the page has none. */
const fieldsOf = (step: Extract<Step, { readonly do: "read" }>, found: Found) =>
  Object.fromEntries(
    Object.keys(step.fields).map((key) => [key, found[key] ?? null])
  );

const isList = (
  found: Found | readonly Found[] | undefined
): found is readonly Found[] => Array.isArray(found);

/** web-sessions reading pages: what each read step finds, by its `as`. */
const pagesShow =
  (found: Readonly<Record<string, Found | readonly Found[]>>) =>
  (input: RunInput) =>
    Effect.succeed({
      account: "personal",
      results: Object.fromEntries(
        input.steps.flatMap(
          (s): readonly (readonly [string, Schema.Json])[] => {
            if (s.do !== "read") {
              return [];
            }
            const { [s.as]: one } = found;
            if (s.each !== undefined) {
              return [
                [s.as, (isList(one) ? one : []).map((row) => fieldsOf(s, row))],
              ];
            }
            return one === undefined || isList(one)
              ? []
              : [[s.as, fieldsOf(s, one)]];
          }
        )
      ),
    });

test("reads the profile: the top, which gives its address, then its lists, Featured apart", async () => {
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
    ],
    ["/in/example-person-000/details/featured/"],
  ]);
  assert.deepEqual(profile.not_read, []);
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
  assert.deepEqual(profile.possibly_more, [
    "experience",
    "education",
    "skills",
    "featured",
  ]);
  // Each list waits for an entry or the empty list it knows; reading never clicks.
  for (const r of h.runs) {
    assert.equal(r.intent, "read");
    assert.deepEqual(
      [...new Set(r.steps.map((step) => step.do))],
      r === h.runs[0] ? ["go", "read"] : ["go", "wait", "read"]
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
  name: "Example Person",
  open: null,
  titles: null,
};

test.each([null, " "])(
  "a profile page without a name (%j) was not read: a failure, never an empty profile",
  async (name) => {
    const h = harness(
      pagesShow({
        education: [],
        experience: [],
        featured: [],
        skills: [],
        top: { ...blankTop, name },
      })
    );
    const failed = failure(await h.go(call(getProfile, {})));
    assert.ok(failed instanceof UnexpectedPage, JSON.stringify(failed));
    assert.match(failed.what, /no name was found/u);
    // Nor are its lists opened: one page was enough to know.
    assert.equal(h.runs.length, 1);
  }
);

test("reads only the lists asked for, the top from /in/me/, and learns the address once", async () => {
  const h = harness(pagesShow({ skills: [], top: blankTop }));
  const both = success(
    await h.go(
      Effect.zip(
        call(getProfile, { sections: ["skills"] }),
        call(getProfile, { sections: [] })
      )
    )
  );
  // Nothing of it was on the page: named, and never told as "has none" or "not open".
  assert.deepEqual(both[0].not_read, ["about", "headline", "open_to_work"]);
  assert.ok(!("about" in both[0]) && !("open_to_work" in both[0]));
  assert.equal(both[0].experience, undefined);
  assert.deepEqual(both[0].skills, []);
  assert.equal(both[1].skills, undefined);
  assert.deepEqual(both[0].possibly_more, ["skills"]);
  assert.deepEqual(both[1].possibly_more, []);
  assert.deepEqual(h.runs.map(paths), [
    ["/in/me/"],
    ["/in/example-person-000/details/skills/"],
    ["/in/me/"],
  ]);
});

test("waits for a list as long as the settings say", async () => {
  const pages = pagesShow({
    me: { link: PROFILE_LINK },
    skills: [],
    top: blankTop,
  });
  const h = harness(
    (input, plain) => (input.intent === "read" ? pages(input) : plain(input)),
    { save_wait_ms: 9000 }
  );
  success(
    await h.go(
      Effect.andThen(
        call(previewSetHeadline, { audience, headline: "x" }),
        call(getProfile, { sections: ["skills"] })
      )
    )
  );
  const wait = h.runs.at(-1)?.steps.at(-2);
  assert.ok(wait?.do === "wait" && "css" in wait.target);
  assert.equal(wait.timeout_ms, 9000);
  assert.match(wait.target.css, /paged-list-item/u);
  assert.match(wait.target.css, /empty-state/u);
  assert.deepEqual(h.runs.map(paths).at(-1), [
    "/in/example-person-000/details/skills/",
  ]);
});

test("a list that shows neither an entry nor a known empty page is left out and named, and the others are read", async () => {
  const pages = pagesShow({
    education: [],
    experience: [{ edit: null, first: "Engineer" }],
    featured: [],
    skills: [{ edit: null, first: "Effect" }],
    top: blankTop,
  });
  // Education and Featured never show what is waited for.
  const h = harness((input) => {
    const at = input.steps.findIndex(
      (step) =>
        step.do === "go" &&
        /\/details\/(?:education|featured)\//u.test(step.path)
    );
    return at === -1
      ? pages(input)
      : Effect.fail(
          new PageChanged({
            expected: "an element",
            site: "linkedin",
            step: at + 2,
          })
        );
  });
  const profile = success(await h.go(call(getProfile, {})));
  assert.deepEqual(profile.not_read.slice(-2), ["education", "featured"]);
  assert.ok(!("education" in profile) && !("featured" in profile));
  assert.deepEqual(profile.possibly_more, ["experience", "skills"]);
  assert.equal(profile.experience?.[0]?.title, "Engineer");
  assert.deepEqual(profile.skills, [{ id: null, name: "Effect" }]);
  // The top, the three lists, those without the one that failed, and Featured.
  assert.deepEqual(
    h.runs.map((r) => paths(r).length),
    [1, 3, 2, 1]
  );
});

const ROLE = {
  company: "Acme",
  end: "present",
  share_with_network: false,
  start: { month: 1, year: 2020 },
  title: "Engineer",
} as const;

const HEADLINE_CSS = 'textarea[id*="profileEditFormElement"][id$="-headline"]';

test("sets the headline in two calls with the same input: its preview, which saves nothing and asks no approval, then the save on the person's allow of exactly that call, once", async () => {
  const h = harness(undefined, { save_wait_ms: 9000 });
  const sentence = `Set the LinkedIn headline to "Staff Engineer at Acme"${SEEN}`;
  const input = {
    account: "personal",
    audience,
    headline: "Staff Engineer at Acme",
  } as const;
  // The preview is no save: it needs neither the harness's session nor an allow.
  const first = success(await h.go(call(previewSetHeadline, input)));
  assert.deepEqual(first, {
    account: "personal",
    change: sentence,
    shown: { headline: "Staff Engineer at Acme" },
    status: "preview",
  });
  assert.deepEqual(h.gate.asked, [], "the preview asked the gate nothing");
  const preview = previewOf(only(writes(h.runs)[0]));
  assert.match(preview.as, /^change_[0-9a-f]{40}$/u);
  const headline = { css: HEADLINE_CSS };
  // The form is filled in (preparing only the open form), read live right before Save, saved.
  const steps = [
    { do: "go", path: "/in/example-person-000/edit/intro/" },
    { do: "wait", target: headline, timeout_ms: 9000 },
    {
      do: "fill",
      prepares: true,
      target: headline,
      value: "Staff Engineer at Acme",
    },
    {
      as: preview.as,
      do: "preview",
      fields: { headline: { css: HEADLINE_CSS, prop: "value" } },
      published: { content: ["headline"] },
    },
    {
      commits: true,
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
      intent: { write: sentence },
      site: "linkedin",
      steps,
    },
  ]);
  assert.equal(saves(h.runs).length, 0, "the first call saves nothing");
  // The same input again without the person's allow: refused, and nothing is sent to web-sessions.
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setHeadline, input, fromSession))),
    "not_allowed"
  );
  assert.equal(h.runs.length, sent, "nothing was sent to web-sessions");
  h.gate.allow(setHeadline, input, SESSION);
  const second = success(await h.go(call(setHeadline, input, fromSession)));
  assert.deepEqual(second, {
    account: "personal",
    change: sentence,
    status: "saved",
  });
  assert.ok(h.runs.every((run) => run.require_egress === undefined));
  // The save's write is built by approvedWrite: an approval for the preview, the same steps and words.
  const [save] = saves(h.runs);
  assert.deepEqual(only(save).steps, steps);
  const { intent } = only(save);
  assert.ok(intent !== "read");
  assert.equal(intent.write, sentence);
  assert.deepEqual(Object.keys(intent.approval?.shows ?? {}), [preview.as]);
  assert.match(intent.approval?.nonce ?? "", /^[0-9a-f]{32}$/u);
  // The allow is spent once: the same call again is refused, and nothing more is sent.
  assert.equal(
    refusedFor(await h.go(call(setHeadline, input, fromSession))),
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

test("a preview whose form reads otherwise than the call is NotAsAgreed, before the person is asked", async () => {
  const h = harness(
    (input, plain) =>
      atPreview(input, { headline: "Staff Engineer" }) ?? plain(input)
  );
  const got = failure(
    await h.go(
      call(previewSetHeadline, { audience, headline: "Staff Engineer " })
    )
  );
  assert.ok(got instanceof NotAsAgreed, JSON.stringify(got));
  assert.equal(got.expected, 'headline: "Staff Engineer "');
  assert.equal(got.found, 'headline: "Staff Engineer"');
  assert.equal(got.step, 4, "the preview right before Save");
  assert.deepEqual(h.gate.asked, []);
});

test("an allow for one change never saves another", async () => {
  const h = harness();
  success(await h.go(call(previewSetHeadline, { audience, headline: "x" })));
  h.gate.allow(setHeadline, { audience, headline: "x" }, SESSION);
  // Another headline: not what the person allowed.
  assert.equal(
    refusedFor(
      await h.go(call(setHeadline, { audience, headline: "y" }, fromSession))
    ),
    "arguments_changed"
  );
  // Another function altogether.
  assert.equal(
    refusedFor(
      await h.go(call(setAbout, { about: "x", audience }, fromSession))
    ),
    "not_allowed"
  );
  assert.equal(saves(h.runs).length, 0, "nothing was sent to save");
  assert.equal(h.gate.size, 1, "the allow for x is still unspent");
});

// Every way approval-gate lets a call through without a person's allow of it: none leaves a receipt.
for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
  test(`a save the gate let through by ${mode} has no allow, and is refused with nothing sent`, async () => {
    const h = harness();
    const again = { audience, headline: "x" };
    success(await h.go(call(previewSetHeadline, again)));
    h.gate.decide(mode, SESSION, setHeadline.id, again);
    const sent = h.runs.length;
    assert.equal(
      refusedFor(await h.go(call(setHeadline, again, fromSession))),
      "not_allowed"
    );
    assert.equal(h.runs.length, sent);
  });
}

test("a save called by another worker is refused, even with the harness's session stamp and the person's allow", async () => {
  const h = harness(undefined, { caller: "another-worker" });
  const input = { audience, headline: "x" };
  success(await h.go(call(previewSetHeadline, input)));
  h.gate.allow(setHeadline, input, SESSION);
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setHeadline, input, fromSession))),
    "not_through_harness"
  );
  assert.equal(h.runs.length, sent);
  assert.equal(h.gate.size, 1, "the allow is still there");
});

test("an About longer than approval-gate's card shows is refused, and nothing is sent", async () => {
  const h = harness();
  const input = { about: "x".repeat(257), audience };
  const first = success(await h.go(call(previewSetAbout, input)));
  assert.equal(first.status, "preview");
  h.gate.allow(setAbout, input, SESSION);
  const sent = h.runs.length;
  assert.equal(
    refusedFor(await h.go(call(setAbout, input, fromSession))),
    "not_shown_in_full"
  );
  assert.equal(h.runs.length, sent);
});

test("the describe functions say in one line what a held call would do and who sees it, from its input alone", async () => {
  const h = harness();
  const lines = success(
    await h.go(
      Effect.all([
        call(describeSetHeadline, {
          arguments: { audience, headline: "Staff" },
        }),
        call(describeSetAbout, {
          arguments: { about: "Hi.", account: "work", audience },
        }),
        call(describeRemoveExperience, {
          arguments: { audience, id: "12", title: "Engineer" },
        }),
        call(describeEditEducation, {
          arguments: { audience, grade: "Example grade", id: "77" },
        }),
        call(describeSetOpenToWork, {
          arguments: { open: true, visibility: "recruiters_only" },
        }),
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
      `Set the LinkedIn headline to "Staff"${SEEN}. As default account`,
      `Set the LinkedIn About section to "Hi."${SEEN}. As account "work"`,
      `Remove the role "Engineer" (id 12) from the LinkedIn profile${SEEN}. As default account`,
      `Change the LinkedIn education with id 77${SEEN}: grade "Example grade". As default account`,
      "Turn Open to work on on the LinkedIn profile, seen by recruiters only, with the roles its form already has. As default account",
      'Add the role "Engineer" at "Acme" to the LinkedIn profile, not shared with the person\'s network: from January 2020, to present. As default account',
      'Add the school "Example University" to the LinkedIn profile, SHARED with the person\'s network. As default account',
    ]
  );
  assert.equal(h.runs.length, 0, "describing opens no page");
});

test("sets the about section", async () => {
  const h = harness();
  const out = success(
    await h.go(
      call(previewSetAbout, { about: "Line one.\nLine two.", audience })
    )
  );
  assert.equal(
    out.change,
    `Set the LinkedIn About section to "Line one.\\nLine two."${SEEN}`
  );
  assert.deepEqual(out.shown, { about: "Line one.\nLine two." });
  const write = only(writes(h.runs)[0]);
  assert.deepEqual(paths(write), ["/in/example-person-000/edit/about/"]);
  heldWrite(write, "about");
});

test("adds a role: reads whether the form ticks 'currently working', unticks it for an end date, and reads back what it typed and chose", async () => {
  const h = harness(formShows({ [EXPERIENCE.current]: "" }));
  const out = success(
    await h.go(
      call(previewAddExperience, {
        company: "Acme",
        employment_type: "full_time",
        end: { month: 3, year: 2025 },
        location: "Springfield",
        location_type: "hybrid",
        share_with_network: false,
        start: { month: 1, year: 2020 },
        title: "Engineer",
      })
    )
  );
  assert.equal(
    out.change,
    'Add the role "Engineer" at "Acme" to the LinkedIn experience, with employment type Full-time, end March 2025, location "Springfield", location type Hybrid and start January 2020, not shared with the person\'s network'
  );
  // What Save sends is read back as the call gave it: text, places and the pickers' option values.
  assert.deepEqual(out.shown, {
    company: "Acme",
    end_month: "3",
    end_year: "2025",
    location: "Springfield",
    share: "false",
    start_month: "1",
    start_year: "2020",
    title: "Engineer",
  });
  const [read, write] = h.runs.slice(1);
  assert.deepEqual(paths(only(read)), [
    "/in/example-person-000/edit/forms/position/new/",
  ]);
  const { steps } = only(write);
  assert.ok(steps.some((s) => clicks(s, EXPERIENCE.current)));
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
  // Who is told is the form's share switch, read live as the audience.
  const preview = heldWrite(only(write), "a new role");
  assert.deepEqual(preview.fields.share, { css: SHARE, prop: "checked" });
  assert.deepEqual(preview.fields.title, {
    css: EXPERIENCE.title,
    prop: "value",
  });
  assert.equal(preview.published?.audience, "share");
  assert.equal(preview.published?.content.includes("share"), false);
});

test("adds a current role without touching a box that is already ticked", async () => {
  const h = harness(formShows({ [EXPERIENCE.current]: "" }));
  success(await h.go(call(previewAddExperience, ROLE)));
  const write = only(writes(h.runs)[0]);
  assert.equal(
    write.steps.some((s) => clicks(s, EXPERIENCE.current)),
    false
  );
});

/** Whether a run clicks the share switch. */
const clicksShare = (r: RunInput) => r.steps.some((s) => clicks(s, SHARE));

test("adding a role or a school sets LinkedIn's share switch as the call says, off unless asked, reads it live right before Save, and the sentence says which", async () => {
  // LinkedIn's form starts with the switch on.
  const on = harness(formShows({ [EXPERIENCE.current]: "", [SHARE]: "" }));
  const quiet = success(await on.go(call(previewAddExperience, ROLE)));
  assert.ok(
    quiet.change.endsWith(", not shared with the person's network"),
    quiet.change
  );
  assert.equal(quiet.shown?.share, "false");
  const shared = success(
    await on.go(
      call(previewAddExperience, { ...ROLE, share_with_network: true })
    )
  );
  assert.ok(
    shared.change.endsWith(", shared with the person's network"),
    shared.change
  );
  assert.equal(shared.shown?.share, "true");
  const school = success(
    await on.go(
      call(previewAddEducation, {
        school: "Example University",
        share_with_network: false,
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
  // The school's form is read first, for the switch, as the role's is.
  assert.ok(
    on.runs.some(
      (r) =>
        r.intent === "read" &&
        paths(r).includes("/in/example-person-000/edit/forms/education/new/")
    )
  );
  for (const run of writes(on.runs)) {
    assert.equal(heldWrite(run, "an add").published?.audience, "share");
  }

  // A form that shows it off is switched on only when asked.
  const off = harness(formShows({ [EXPERIENCE.current]: "" }));
  success(await off.go(call(previewAddExperience, ROLE)));
  success(
    await off.go(
      call(previewAddExperience, { ...ROLE, share_with_network: true })
    )
  );
  const [stays, turned] = writes(off.runs).map(only);
  assert.equal(clicksShare(only(stays)), false, "left off");
  assert.equal(clicksShare(only(turned)), true, "switched on, as asked");

  // A switch that does not stand as asked right before Save (a page's script turned it back) is
  // NotAsAgreed, and the person is not asked.
  const turnedBack = harness((input, plain) => {
    const at = input.steps.find((s) => s.do === "preview");
    return at?.do === "preview" && input.intent !== "read"
      ? (atPreview(input, { ...quiet.shown, share: "true" }) ?? plain(input))
      : plain(input);
  });
  const got = failure(await turnedBack.go(call(previewAddExperience, ROLE)));
  assert.ok(got instanceof NotAsAgreed, JSON.stringify(got));
  assert.deepEqual(turnedBack.gate.asked, []);
});

test("an add saves on the person's allow of exactly that call, with the share switch as asked among what approvedWrite holds the form to", async () => {
  const h = harness();
  const first = success(await h.go(call(previewAddExperience, ROLE)));
  h.gate.allow(addExperience, ROLE, SESSION);
  const saved = success(await h.go(call(addExperience, ROLE, fromSession)));
  assert.equal(saved.status, "saved");
  assert.equal(saved.change, first.change);
  const [save] = saves(h.runs);
  assert.deepEqual(only(save).steps, only(writes(h.runs)[0]).steps);
  // Shared, when the person allowed it unshared, is another call: refused, nothing sent.
  const sent = h.runs.length;
  h.gate.allow(
    addEducation,
    { school: "S", share_with_network: false },
    SESSION
  );
  assert.equal(
    refusedFor(
      await h.go(
        call(
          addEducation,
          { school: "S", share_with_network: true },
          fromSession
        )
      )
    ),
    "arguments_changed"
  );
  assert.equal(h.runs.length, sent);
});

test("edits a role: names it as its form shows it and changes only the fields given", async () => {
  const h = harness(
    formShows({ [EXPERIENCE.company]: "Acme", [EXPERIENCE.title]: "Engineer" })
  );
  const out = success(
    await h.go(
      call(previewEditExperience, {
        audience,
        end: "present",
        id: "12",
        title: "Staff Engineer",
      })
    )
  );
  assert.equal(
    out.change,
    `Change the LinkedIn role "Engineer at Acme" (id 12): end present and title "Staff Engineer"${SEEN}`
  );
  // Only what the call sets is read back: the title; the box an end of present ticks is not.
  assert.deepEqual(out.shown, { title: "Staff Engineer" });
  const write = only(writes(h.runs)[0]);
  assert.deepEqual(paths(write), [
    "/in/example-person-000/edit/forms/position/12/",
  ]);
  const fills = write.steps.filter((s) => s.do === "fill");
  assert.equal(fills.length, 1);
  assert.ok(write.steps.some((s) => clicks(s, EXPERIENCE.current)));
  const preview = heldWrite(write, "a role's edit");
  assert.equal(preview.published?.audience, undefined, "stated, not read");
});

test("an edit that names nothing the form reads back as given is refused before anything runs", async () => {
  const h = harness();
  const results = await Promise.all([
    h.go(call(previewEditExperience, { audience, id: "12" })),
    h.go(call(previewEditExperience, { audience, end: "present", id: "12" })),
    h.go(
      call(previewEditExperience, {
        audience,
        employment_type: "contract",
        id: "12",
        location_type: "remote",
      })
    ),
    h.go(call(previewEditEducation, { audience, id: "77" })),
  ]);
  for (const result of results) {
    assert.equal(result._tag, "Failure");
  }
  assert.equal(h.runs.length, 0);
  // Beside a field it reads back, the employment type changes too.
  success(
    await h.go(
      call(previewEditExperience, {
        audience,
        employment_type: "contract",
        id: "12",
        title: "Engineer",
      })
    )
  );
});

test("who sees it is one of the arguments the person approves: a save or preview without it is refused by its contract", () => {
  for (const fn of [setHeadline, previewSetHeadline]) {
    assert.ok(
      Option.isNone(Schema.decodeUnknownOption(fn.input)({ headline: "x" })),
      fn.id
    );
    assert.ok(
      Option.isNone(
        Schema.decodeUnknownOption(fn.input)({
          audience: "only me",
          headline: "x",
        })
      ),
      fn.id
    );
  }
});

test("removes a role named as the person knows it, through Delete and LinkedIn's confirmation, whose button is the commit", async () => {
  const h = harness(formShows({ [EXPERIENCE.title]: "Engineer" }));
  const out = success(
    await h.go(
      call(previewRemoveExperience, { audience, id: "12", title: "Engineer" })
    )
  );
  assert.equal(
    out.change,
    `Remove the role "Engineer" (id 12) from the LinkedIn profile${SEEN}`
  );
  assert.deepEqual(out.shown, { title: "Engineer" });
  const write = only(writes(h.runs)[0]);
  assert.deepEqual(
    write.steps.map((s) => s.do),
    ["go", "wait", "click", "wait", "preview", "click", "wait"]
  );
  heldWrite(write, "a removal");
});

test("a removal whose form names another entry is NotAsAgreed at the preview, and nothing is asked", async () => {
  const h = harness(formShows({ [EXPERIENCE.title]: "Intern" }));
  const got = failure(
    await h.go(
      call(previewRemoveExperience, { audience, id: "12", title: "Engineer" })
    )
  );
  assert.ok(got instanceof NotAsAgreed, JSON.stringify(got));
  assert.equal(got.found, 'title: "Intern"');
  assert.deepEqual(h.gate.asked, []);
});

test("education: add, edit and remove", async () => {
  const h = harness(formShows({ [EDUCATION.school]: "Example University" }));
  const added = success(
    await h.go(
      call(previewAddEducation, {
        degree: "BSc",
        end: { year: 2014 },
        school: "Example University",
        share_with_network: false,
      })
    )
  );
  assert.equal(
    added.change,
    'Add the school "Example University" to the LinkedIn education, with degree "BSc" and end 2014, not shared with the person\'s network'
  );
  assert.deepEqual(added.shown, {
    degree: "BSc",
    end_year: "2014",
    school: "Example University",
    share: "false",
  });
  const edited = success(
    await h.go(
      call(previewEditEducation, { audience, grade: "Example grade", id: "77" })
    )
  );
  assert.equal(
    edited.change,
    `Change the LinkedIn education "Example University" (id 77): grade "Example grade"${SEEN}`
  );
  const removed = success(
    await h.go(
      call(previewRemoveEducation, {
        audience,
        id: "77",
        school: "Example University",
      })
    )
  );
  assert.equal(
    removed.change,
    `Remove the education "Example University" (id 77) from the LinkedIn profile${SEEN}`
  );
  assert.deepEqual(writes(h.runs).map(paths), [
    ["/in/example-person-000/edit/forms/education/new/"],
    ["/in/example-person-000/edit/forms/education/77/"],
    ["/in/example-person-000/edit/forms/education/77/"],
  ]);
});

test("skills: add takes LinkedIn's suggestion only when it reads as given; remove names the skill", async () => {
  const h = harness(formShows({ [SKILL.name]: "Effect" }));
  const added = success(
    await h.go(call(previewAddSkill, { audience, name: "TypeScript" }))
  );
  assert.equal(
    added.change,
    `Add the skill "TypeScript" to the LinkedIn profile${SEEN}`
  );
  const removed = success(
    await h.go(call(previewRemoveSkill, { audience, id: "5", name: "Effect" }))
  );
  assert.equal(
    removed.change,
    `Remove the skill "Effect" (id 5) from the LinkedIn profile${SEEN}`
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
  // LinkedIn's suggestion reads otherwise: the profile would say something else, so it stops here.
  const other = harness(
    (input, plain) =>
      atPreview(input, { skill: "TypeScript (programming language)" }) ??
      plain(input)
  );
  const got = failure(
    await other.go(call(previewAddSkill, { audience, name: "TypeScript" }))
  );
  assert.ok(got instanceof NotAsAgreed, JSON.stringify(got));
  assert.equal(got.found, 'skill: "TypeScript (programming language)"');
});

test("open to work: on with its visibility, read live as who sees it; off refused naming its route before anything; on without a visibility or with roles refused", async () => {
  const h = harness();
  const on = success(
    await h.go(
      call(previewSetOpenToWork, {
        open: true,
        visibility: "recruiters_only",
      })
    )
  );
  assert.equal(
    on.change,
    "Turn Open to work on on the LinkedIn profile, seen by recruiters only"
  );
  assert.deepEqual(on.shown, { visibility: "true" });
  const onRun = only(writes(h.runs)[0]);
  const radio = '.artdeco-modal input[type="radio"][value="RECRUITERS_ONLY"]';
  assert.ok(onRun.steps.some((s) => clicks(s, radio)));
  const preview = heldWrite(onRun, "open to work");
  assert.deepEqual(preview.fields, {
    visibility: { css: radio, prop: "checked" },
  });
  assert.deepEqual(preview.published, {
    audience: "visibility",
    content: ["visibility"],
  });
  // Off: refused, the route named, before any page or approval; an allow is left unspent.
  const before = h.runs.length;
  h.gate.allow(setOpenToWork, { open: false }, SESSION);
  const results = await Promise.all([
    h.go(call(previewSetOpenToWork, { open: false })),
    h.go(call(setOpenToWork, { open: false }, fromSession)),
  ]);
  for (const result of results) {
    const got = failure(result);
    assert.ok(got instanceof NeedsAnotherRoute, JSON.stringify(got));
    assert.equal(got.route, "LinkedIn's own app, by the person");
  }
  assert.equal(h.gate.size, 1, "the allow is unspent");
  // LinkedIn's own suggestion for a role would be saved, and nothing reads it back.
  const roles = {
    open: true,
    titles: ["Staff Engineer"],
    visibility: "recruiters_only",
  } as const;
  const refused = await Promise.all([
    h.go(call(previewSetOpenToWork, { open: true })),
    h.go(call(previewSetOpenToWork, roles)),
    h.go(call(setOpenToWork, roles, fromSession)),
  ]);
  for (const result of refused) {
    const got = failure(result);
    assert.ok(!(got instanceof NeedsPersonApproval), JSON.stringify(got));
  }
  assert.equal(h.runs.length, before);
});

test("featured: a link, a post, removing one, and an upload refused naming its route", async () => {
  const h = harness(
    formShows({
      [FEATURED.title]: "My talk",
      [POST.urn]: "urn:li:activity:7",
    })
  );
  const link = success(
    await h.go(
      call(previewAddFeatured, {
        audience,
        item: { kind: "link", title: "Talk", url: "https://example.com/talk" },
      })
    )
  );
  assert.equal(
    link.change,
    `Feature the link https://example.com/talk on the LinkedIn profile, with title "Talk"${SEEN}`
  );
  assert.deepEqual(link.shown, {
    title: "Talk",
    url: "https://example.com/talk",
  });
  const post = success(
    await h.go(
      call(previewAddFeatured, {
        audience,
        item: { kind: "post", post: "urn:li:activity:7" },
      })
    )
  );
  assert.equal(
    post.change,
    `Feature the post urn:li:activity:7 at the top of the LinkedIn profile${SEEN}`
  );
  // The post's urn, which LinkedIn puts on it, is what the preview holds the menu's item to.
  assert.deepEqual(post.shown, { post: "urn:li:activity:7" });
  const removed = success(
    await h.go(
      call(previewRemoveFeatured, { audience, id: "3", title: "My talk" })
    )
  );
  assert.equal(
    removed.change,
    `Remove the featured item "My talk" (id 3) from the LinkedIn profile${SEEN}`
  );
  assert.deepEqual(writes(h.runs).map(paths), [
    ["/in/example-person-000/edit/forms/featured/link/new/"],
    ["/feed/update/urn:li:activity:7/"],
    ["/in/example-person-000/edit/forms/featured/3/"],
  ]);
  const before = h.runs.length;
  const media = failure(
    await h.go(
      call(previewAddFeatured, {
        audience,
        item: { kind: "media", name: "cv.pdf" },
      })
    )
  );
  assert.ok(media instanceof NeedsAnotherRoute, JSON.stringify(media));
  assert.equal(media.route, "LinkedIn's own app");
  assert.equal(media.reason, "web-sessions has no step that uploads a file");
  // Its save is refused the same way before it asks: the person's allow is left unspent.
  const upload = {
    audience,
    item: { kind: "media", name: "cv.pdf" },
  } as const;
  h.gate.allow(addFeatured, upload, SESSION);
  const saved = failure(await h.go(call(addFeatured, upload, fromSession)));
  assert.ok(saved instanceof NeedsAnotherRoute, JSON.stringify(saved));
  assert.equal(h.gate.size, 1, "the allow is unspent");
  assert.equal(h.runs.length, before, "nothing was sent to web-sessions");
});

/** One change as the tests make it: its preview, and its save with the same input. */
interface Made {
  readonly preview: () => Effect.Effect<
    typeof setHeadline.output.Type,
    unknown,
    IIIWorker
  >;
  readonly save: (
    options?: typeof fromSession
  ) => Effect.Effect<typeof setHeadline.output.Type, unknown, IIIWorker>;
  /** The person allows exactly the call `save(fromSession)` makes. */
  readonly allow: (gate: ReturnType<typeof harness>["gate"]) => void;
}

/** A change of `preview` and `save`, with `input`. */
const change = <I, E, E2>(
  preview: FunctionSpec<I, typeof setHeadline.output.Type, E>,
  save: FunctionSpec<I, typeof setHeadline.output.Type, E2>,
  input: I
): Made => ({
  allow: (gate) => {
    gate.allow(save, input, SESSION);
  },
  preview: () => call(preview, input),
  save: (options) => call(save, input, options),
});

/** Every change. */
const EVERY: readonly Made[] = [
  change(previewSetHeadline, setHeadline, { audience, headline: "x" }),
  change(previewSetAbout, setAbout, { about: "x", audience }),
  change(previewAddExperience, addExperience, {
    company: "A",
    end: "present",
    share_with_network: false,
    start: { month: 1, year: 2020 },
    title: "T",
  }),
  change(previewEditExperience, editExperience, {
    audience,
    id: "12",
    title: "T",
  }),
  change(previewRemoveExperience, removeExperience, {
    audience,
    id: "12",
    title: "T",
  }),
  change(previewAddEducation, addEducation, {
    school: "S",
    share_with_network: true,
  }),
  change(previewEditEducation, editEducation, {
    audience,
    grade: "6",
    id: "77",
  }),
  change(previewRemoveEducation, removeEducation, {
    audience,
    id: "77",
    school: "S",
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
    title: "T",
  }),
];

/** Forms as LinkedIn sends them for every change above: the entries' names, the post's urn. */
const SENT = {
  [EDUCATION.school]: "S",
  [EXPERIENCE.title]: "T",
  [POST.urn]: "urn:li:activity:7",
  [SKILL.name]: "Effect",
};

test("every change fills its form, reads it right before the one step that commits, is refused without the allow, and saves the same steps on the person's allow of exactly that call", async () => {
  // Each change on its own stand-in.
  await Promise.all(
    EVERY.map(async ({ allow, preview, save }) => {
      const h = harness(formShows(SENT));
      const first = success(await h.go(preview()));
      assert.equal(first.status, "preview", first.change);
      assert.equal(saves(h.runs).length, 0, first.change);
      const { steps } = only(writes(h.runs)[0]);
      heldWrite(only(writes(h.runs)[0]), first.change);
      const sent = h.runs.length;
      assert.equal(
        refusedFor(await h.go(save(fromSession))),
        "not_allowed",
        first.change
      );
      assert.equal(h.runs.length, sent, `${first.change}: nothing sent`);
      allow(h.gate);
      // approvedWrite builds the write from the person's approval and the call's own arguments.
      const second = success(await h.go(save(fromSession)));
      assert.equal(second.status, "saved", first.change);
      assert.equal(second.change, first.change);
      const saved = only(saves(h.runs)[0]);
      assert.deepEqual(saved.steps, steps, first.change);
      assert.ok(saved.intent !== "read");
      assert.equal(saved.intent.write, first.change);
    })
  );
});

test("every change's save made outside the agent harness's session is refused, with the person's allow there, and nothing is sent", async () => {
  await Promise.all(
    EVERY.map(async ({ allow, preview, save }) => {
      const h = harness(formShows(SENT));
      const first = success(await h.go(preview()));
      allow(h.gate);
      const sent = h.runs.length;
      assert.equal(
        refusedFor(await h.go(save())),
        "not_through_harness",
        first.change
      );
      assert.equal(h.runs.length, sent, first.change);
      assert.equal(h.gate.size, 1, `${first.change}: the allow is unspent`);
    })
  );
});

/** Save pressed, then the run failed: web-sessions cannot tell whether LinkedIn saved. */
const maybeDone = new MaybeDone({
  cause: "PageChanged",
  committed: 5,
  site: "linkedin",
  step: 6,
});

test("a missing entry on a partial page cannot confirm a removal", async () => {
  const input = { audience, id: "5", name: "Effect" } as const;
  const h = harness((run, plain) => {
    if (run.intent !== "read" && run.intent.approval !== undefined) {
      return Effect.fail(maybeDone);
    }
    if (run.steps.some((step) => step.do === "read" && step.as === "skills")) {
      return pagesShow({ skills: [], top: blankTop })(run);
    }
    return plain(run, { [SKILL.name]: input.name });
  });
  success(await h.go(call(previewRemoveSkill, input)));
  h.gate.allow(removeSkill, input, SESSION);
  const got = failure(await h.go(call(removeSkill, input, fromSession)));
  assert.ok(got instanceof MaybeDone);
  assert.equal(saves(h.runs).length, 1);
});

/** web-sessions where Save acts and the run fails after it, with the profile's top showing `headline`. */
const afterSave =
  (headline: string) => (input: RunInput, plain: typeof plainAnswer) => {
    if (input.intent !== "read" && input.intent.approval !== undefined) {
      return Effect.fail(maybeDone);
    }
    if (input.steps.some((s) => s.do === "read" && s.as === "top")) {
      return pagesShow({ top: { ...blankTop, headline } })(input);
    }
    return plain(input);
  };

test("a save web-sessions did not answer reads the profile back too, and is never told as one that did nothing", async () => {
  const input = { audience, headline: "Staff Engineer" } as const;
  const ended = await Promise.all(
    ["Staff Engineer", "Engineer at Acme"].map(async (shown) => {
      const after = afterSave(shown);
      const h = harness((run, plain) =>
        run.intent !== "read" && run.intent.approval !== undefined
          ? Effect.die(new Error("no answer"))
          : after(run, plain)
      );
      h.gate.allow(setHeadline, input, SESSION);
      const result = await h.go(call(setHeadline, input, fromSession));
      assert.equal(saves(h.runs).length, 1, "the save ran once");
      return result;
    })
  );
  const [saved, unknown] = ended;
  assert.ok(saved !== undefined && unknown !== undefined);
  assert.equal(success(saved).status, "saved");
  const got = failure(unknown);
  assert.ok(got instanceof MaybeDone, JSON.stringify(got));
});

test("a save whose run fails after Save acted reads the profile back: saved when it shows the change, else MaybeDone, never run again", async () => {
  const input = { audience, headline: "Staff Engineer" } as const;
  const shows = harness(afterSave("Staff Engineer"));
  success(await shows.go(call(previewSetHeadline, input)));
  shows.gate.allow(setHeadline, input, SESSION);
  const saved = success(await shows.go(call(setHeadline, input, fromSession)));
  assert.equal(saved.status, "saved");
  assert.equal(saves(shows.runs).length, 1, "the save ran once");
  assert.equal(
    shows.runs.at(-1)?.intent,
    "read",
    "then the profile was read back"
  );

  const not = harness(afterSave("Engineer at Acme"));
  success(await not.go(call(previewSetHeadline, input)));
  not.gate.allow(setHeadline, input, SESSION);
  const got = failure(await not.go(call(setHeadline, input, fromSession)));
  assert.ok(got instanceof MaybeDone, JSON.stringify(got));
  assert.equal(got.committed, 5);
  assert.equal(
    saves(not.runs).length,
    1,
    "never run again as if nothing happened"
  );

  // An edit, which the profile cannot confirm field by field, passes MaybeDone on as it came.
  const edit = { audience, id: "12", title: "Staff" } as const;
  const e = harness(afterSave("x"));
  success(await e.go(call(previewEditExperience, edit)));
  e.gate.allow(editExperience, edit, SESSION);
  const passed = failure(await e.go(call(editExperience, edit, fromSession)));
  assert.ok(passed instanceof MaybeDone, JSON.stringify(passed));
  assert.equal(saves(e.runs).length, 1);
  assert.equal(e.runs.at(-1)?.intent !== "read", true, "nothing read after it");
});

test("each web-sessions failure comes back typed and is not retried", async () => {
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
        await h.go(call(previewSetHeadline, { audience, headline: "x" }))
      );
      assert.equal(got?._tag, sent._tag);
      assert.equal(writes(h.runs).length, 1, `${sent._tag} was not retried`);
    })
  );
});

test("a checkpoint while learning the address is NeedsPerson at once, with what to do", async () => {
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
  const got = failure(
    await h.go(call(previewSetHeadline, { audience, headline: "x" }))
  );
  assert.ok(got instanceof NeedsPerson);
  assert.equal(got.why, "confirm_identity");
  assert.equal(h.runs.length, 1);
});

test("PageChanged comes back and the profile's address is learned again on the next call", async () => {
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
      call(previewSetHeadline, { audience, headline: "x" }).pipe(Effect.flip),
      call(previewSetHeadline, { audience, headline: "y" })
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

test("an address that is not a profile is UnexpectedPage, and nothing is written", async () => {
  const h = harness((input) =>
    Effect.succeed({
      account: "personal",
      results: input.intent === "read" ? { me: { link: null } } : {},
    })
  );
  const got = failure(
    await h.go(call(previewSetHeadline, { audience, headline: "x" }))
  );
  assert.equal(got?._tag, "UnexpectedPage");
  assert.equal(writes(h.runs).length, 0);
});

test("registers LinkedIn with web-sessions at the pace in the settings, with its trouble pages", async () => {
  const h = harness(undefined, { pace_ms: 8000 });
  success(
    await h.go(waitFor("LinkedIn registered", () => h.registrations.length > 0))
  );
  const [site] = h.registrations;
  assert.equal(site?.id, "linkedin");
  assert.equal(site?.pace_ms, 8000);
  assert.equal(site?.contract, 3);
  assert.deepEqual(site?.origins, ["https://www.linkedin.com"]);
  assert.deepEqual(site?.endpoints, []);
  assert.ok((site?.trouble?.confirm_identity ?? []).length > 0);
  assert.ok((site?.trouble?.captcha ?? []).length > 0);
});

test("every change is a send that asks first, its preview only reads; only reading, previewing, describing and what reaches nobody are open to agents", async () => {
  const PAIRS = [
    [previewSetHeadline, setHeadline],
    [previewSetAbout, setAbout],
    [previewAddExperience, addExperience],
    [previewEditExperience, editExperience],
    [previewRemoveExperience, removeExperience],
    [previewAddEducation, addEducation],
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
    // The save takes exactly the preview's input: the change itself, no digest.
    assert.equal(save.input, preview.input, save.id);
  }
  // iii's rules are told a preview reads and a save writes, for the account.
  assert.deepEqual(
    previewSetHeadline.guarding?.facts?.({ audience, headline: "x" }),
    { effect: "read" }
  );
  assert.deepEqual(
    setHeadline.guarding?.facts?.({ account: "work", audience, headline: "x" }),
    { account: "work", effect: "write" }
  );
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
      ...[...PAIRS.map(([, save]) => save), ...SENDS].map(
        (fn) => `- ${describeId(fn)}`
      ),
      ...OPEN.map((fn) => `- ${fn.id}`),
    ]
  );
});
