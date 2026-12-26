// The line the person reads before a change to their profile is saved: every field a call can give is
// in it, beside a long text too, and a call with no room for all of it is refused.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses, unshownFields } from "person-approval/testing";
import type { LineFields } from "person-approval/testing";
import { test } from "vitest";

import {
  addEducation,
  addExperience,
  addFeatured,
  addSkill,
  describeAddEducation,
  describeAddExperience,
  describeAddFeatured,
  describeAddSkill,
  describeEditEducation,
  describeEditExperience,
  describeRemoveEducation,
  describeRemoveExperience,
  describeRemoveFeatured,
  describeRemoveSkill,
  describeSetAbout,
  describeSetHeadline,
  describeSetOpenToWork,
  editEducation,
  editExperience,
  NeedsPersonApproval,
  previewEditEducation,
  removeEducation,
  removeExperience,
  removeFeatured,
  removeSkill,
  setAbout,
  setHeadline,
  setOpenToWork,
} from "../src/contracts.ts";
import { PROFILE_AUDIENCE } from "../src/shapes.ts";
import { fromSession, harness } from "./harness.ts";

const audience = PROFILE_AUDIENCE;
const LONG = "word ".repeat(40);
const ACCOUNT = { account: "work" } as const;
const { go, runs } = harness();

const lineOf =
  <I, O extends { readonly summary: string }, E>(
    describe: FunctionSpec<{ readonly arguments: I }, O, E>
  ) =>
  async (input: I) => {
    const read = await go(call(describe, { arguments: input }));
    assert.ok(read._tag === "Success", JSON.stringify(read));
    return read.success.summary;
  };

/** The problems of one change's line; none when every field is in it. */
const problems = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    unknown
  >,
  rest: Omit<LineFields<I, O, E>, "contract" | "held" | "lineOf"> &
    Partial<Pick<LineFields<I, O, E>, "held">>
) =>
  await unshownFields({
    held: {},
    ...rest,
    contract,
    lineOf: lineOf(describe),
  });

test("every field of the headline, the About text and a skill is in its line", async () => {
  assert.deepEqual(
    [
      ...(await problems(setHeadline, describeSetHeadline, {
        crowd: { headline: LONG },
        plain: { audience, headline: "Engineer" },
        samples: [ACCOUNT, { headline: "Staff" }],
      })),
      ...(await problems(setAbout, describeSetAbout, {
        crowd: { about: LONG.repeat(10) },
        plain: { about: "Hi.", audience },
        samples: [ACCOUNT, { about: "Hello." }],
      })),
      ...(await problems(addSkill, describeAddSkill, {
        crowd: { name: "a".repeat(80) },
        plain: { audience, name: "TypeScript" },
        samples: [ACCOUNT, { name: "Rust" }],
      })),
    ],
    []
  );
});

test("every field of a role is in its line, whether it is added or changed", async () => {
  const details = [
    { description: "Builds things." },
    { employment_type: "contract" },
    { employment_type: "full_time" },
    { end: { month: 2, year: 2021 } },
    { end: { month: 3, year: 2021 } },
    { end: { month: 2, year: 2022 } },
    { location: "Lisbon" },
    { location_type: "remote" },
    { location_type: "hybrid" },
    { start: { month: 2, year: 2020 } },
    { start: { month: 1, year: 2019 } },
    { title: "Staff Engineer" },
    { company: "Initech" },
  ] as const;
  const role = {
    company: "Acme",
    end: "present",
    start: { month: 1, year: 2020 },
    title: "Engineer",
  } as const;
  assert.deepEqual(
    [
      ...(await problems(addExperience, describeAddExperience, {
        crowd: { description: LONG },
        plain: { ...role, share_with_network: false },
        samples: [ACCOUNT, { share_with_network: true }, ...details],
      })),
      ...(await problems(editExperience, describeEditExperience, {
        crowd: { description: LONG },
        plain: { ...role, audience, id: "12" },
        samples: [ACCOUNT, { id: "13" }, ...details],
      })),
    ],
    []
  );
});

test("every field of a school is in its line, whether it is added or changed", async () => {
  const details = [
    { activities: "Chess" },
    { degree: "MSc" },
    { description: "Studied things." },
    { end: { year: 2016 } },
    { end: { year: 2017 } },
    { end: { month: 6, year: 2016 } },
    { field_of_study: "Physics" },
    { grade: "Good" },
    { school: "Another University" },
    { start: { year: 2010 } },
    { start: { year: 2011 } },
    { start: { month: 9, year: 2010 } },
  ] as const;
  assert.deepEqual(
    [
      ...(await problems(addEducation, describeAddEducation, {
        crowd: { description: LONG },
        plain: { school: "Example University", share_with_network: false },
        samples: [ACCOUNT, { share_with_network: true }, ...details],
      })),
      ...(await problems(editEducation, describeEditEducation, {
        crowd: { description: LONG },
        plain: { audience, id: "77", school: "Example University" },
        samples: [ACCOUNT, { id: "78" }, ...details],
      })),
    ],
    []
  );
});

test("a removal's line names the entry and its id, however long the name", async () => {
  const plain = { audience, id: "12" } as const;
  const samples = [ACCOUNT, { id: "13" }] as const;
  assert.deepEqual(
    [
      ...(await problems(removeExperience, describeRemoveExperience, {
        crowd: { title: LONG },
        plain: { ...plain, title: "Engineer" },
        samples: [...samples, { title: "Intern" }],
      })),
      ...(await problems(removeEducation, describeRemoveEducation, {
        crowd: { school: LONG },
        plain: { ...plain, school: "Example University" },
        samples: [...samples, { school: "Another University" }],
      })),
      ...(await problems(removeSkill, describeRemoveSkill, {
        crowd: { name: LONG },
        plain: { ...plain, name: "Rust" },
        samples: [...samples, { name: "Effect" }],
      })),
      ...(await problems(removeFeatured, describeRemoveFeatured, {
        crowd: { title: LONG },
        plain: { ...plain, title: "My talk" },
        samples: [...samples, { title: "My post" }],
      })),
    ],
    []
  );
});

test("Open to work's line says who sees it, and that a call naming roles will be refused", async () => {
  const plain = { open: true, visibility: "recruiters_only" } as const;
  assert.deepEqual(
    await problems(setOpenToWork, describeSetOpenToWork, {
      crowd: { account: "a".repeat(32) },
      held: {
        open: "off is refused by its handler before the person is asked, and its line says so",
        titles: "a call with them is refused",
      },
      plain,
      samples: [ACCOUNT, { visibility: "all_members" }],
    }),
    []
  );
  assert.match(
    await lineOf(describeSetOpenToWork)({ ...plain, titles: ["Engineer"] }),
    /^This will be refused: leave titles out: LinkedIn puts its own suggestion/u
  );
});

test("a featured link's line has its host whole and says what is odd about it", async () => {
  const link = { kind: "link", url: "https://example.com/talk" } as const;
  const isLinks = "what the calls with a link below have";
  assert.deepEqual(
    [
      ...(await problems(addFeatured, describeAddFeatured, {
        crowd: { item: { ...link, title: LONG } },
        held: {
          "item.kind": "a link, a post and a file read otherwise",
          "item.name": "a call with a file is refused by its handler",
          "item.post": "what the calls with a post have",
        },
        plain: { audience, item: { ...link, title: "Talk" } },
        samples: [
          ACCOUNT,
          { item: link },
          { item: { ...link, description: "Slides", title: "Talk" } },
          { item: { ...link, title: "Slides" } },
          {
            item: { ...link, title: "Talk", url: "https://example.org/talk" },
          },
        ],
      })),
      ...(await problems(addFeatured, describeAddFeatured, {
        crowd: { account: "a".repeat(32) },
        held: {
          "item.description": isLinks,
          "item.kind": "a link, a post and a file read otherwise",
          "item.name": "a call with a file is refused by its handler",
          "item.title": isLinks,
          "item.url": isLinks,
        },
        plain: { audience, item: { kind: "post", post: "urn:li:activity:7" } },
        samples: [
          ACCOUNT,
          { item: { kind: "post", post: "urn:li:activity:8" } },
        ],
      })),
      ...(await unmarkedAddresses({
        calls: [{ audience, item: link }],
        contract: addFeatured,
        lineOf: lineOf(describeAddFeatured),
      })),
    ],
    []
  );
});

test("a change with no room in the line is refused, its preview too, and opens no page", async () => {
  const opened = runs.length;
  const tooMuch = {
    activities: LONG,
    audience,
    degree: LONG,
    description: LONG,
    end: { month: 9, year: 2016 },
    field_of_study: LONG,
    grade: LONG,
    id: "77",
    school: LONG,
    start: { month: 9, year: 2010 },
  } as const;
  assert.match(
    await lineOf(describeEditEducation)(tooMuch),
    /^This will be refused: say less in one call/u
  );
  const ended = await Promise.all([
    go(call(previewEditEducation, tooMuch)),
    go(call(editEducation, tooMuch, fromSession)),
  ]);
  for (const result of ended) {
    assert.ok(result._tag === "Failure");
    assert.ok(!(result.failure instanceof NeedsPersonApproval));
  }
  assert.equal(runs.length, opened);
});
