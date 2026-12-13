// The changes: each is previewed by its `::preview` function, then saved by the change itself,
// whose handler asks for the person's approval of exactly that call before anything else
// (`requirePersonApproval(<contract>)`, person-approval), then runs the same steps (approval.ts),
// with the sentence that says what it changes. Forms that need it are read first, so a sentence
// names the entry as the person knows it and a box is ticked only when it is not already. Every run
// is held to the machine's egress (egress.ts): with nowhere to leave from, a preview fails before
// anything is sent, and so does a save, after the approval it asked for is spent.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { NeedsAnotherRoute, UPLOAD } from "./another-route.ts";
import { send } from "./approval.ts";
import type { Asked } from "./approval.ts";
import {
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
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
} from "./contracts.ts";
import * as edits from "./edits.ts";
import type { Change } from "./edits.ts";
import * as entries from "./entries.ts";
import {
  EDUCATION,
  EXPERIENCE,
  FEATURED,
  FORM,
  formPath,
  SKILL,
} from "./pages.ts";
import { shownOn, withVanity } from "./profile.ts";
import { settings } from "./settings.ts";
import type { FeaturedItem, Section } from "./shapes.ts";
import { value } from "./steps.ts";
import { entry } from "./words.ts";

/** A change's input, as its preview takes it, or its save with the previews approved. */
export type With<I> = I & Asked;

/** A change run on its own: the form's steps, at the pace the settings say. */
const run = <E, R>(
  fn: string,
  input: Asked,
  change: (ms: number) => Effect.Effect<Change, E, R>
) =>
  send(
    fn,
    input,
    settings.get.pipe(
      Effect.flatMap(({ save_wait_ms }) => change(save_wait_ms))
    )
  );

/** A change on the account's own profile, which needs its address. */
export const onProfile = <E, R>(
  fn: string,
  input: Asked,
  change: (name: string, ms: number) => Effect.Effect<Change, E, R>
) =>
  withVanity(input.account, (name) => run(fn, input, (ms) => change(name, ms)));

/** Whether a box or switch the form showed is on: its `checked` attribute is there. */
export const ticked = (checked: string | null | undefined) =>
  checked !== null && checked !== undefined;

const headline = (input: With<typeof previewSetHeadline.input.Type>) =>
  onProfile(setHeadline.id, input, (name, ms) =>
    Effect.succeed(edits.headline(name, input.headline, ms))
  );

export const previewSetHeadlineLive = implement(previewSetHeadline, headline);

export const setHeadlineLive = implement(setHeadline, (input) =>
  Effect.gen(function* saveHeadline() {
    const proof = yield* requirePersonApproval(setHeadline);
    return yield* headline({ ...input, proof });
  })
);

const about = (input: With<typeof previewSetAbout.input.Type>) =>
  onProfile(setAbout.id, input, (name, ms) =>
    Effect.succeed(edits.about(name, input.about, ms))
  );

export const previewSetAboutLive = implement(previewSetAbout, about);

export const setAboutLive = implement(setAbout, (input) =>
  Effect.gen(function* saveAbout() {
    const proof = yield* requirePersonApproval(setAbout);
    return yield* about({ ...input, proof });
  })
);

const roleEdit = (input: With<typeof previewEditExperience.input.Type>) =>
  onProfile(editExperience.id, input, (name, ms) =>
    shownOn(
      input.account,
      formPath(name, "position", input.id),
      EXPERIENCE.title,
      {
        company: value(EXPERIENCE.company),
        current: { attr: "checked", css: EXPERIENCE.current },
        title: value(EXPERIENCE.title),
      },
      ms
    ).pipe(
      Effect.map((shown) =>
        entries.editRole(
          name,
          input,
          {
            company: shown.company ?? null,
            current: ticked(shown.current),
            title: shown.title ?? null,
          },
          ms
        )
      )
    )
  );

export const previewEditExperienceLive = implement(
  previewEditExperience,
  roleEdit
);

export const editExperienceLive = implement(editExperience, (input) =>
  Effect.gen(function* saveRoleEdit() {
    const proof = yield* requirePersonApproval(editExperience);
    return yield* roleEdit({ ...input, proof });
  })
);

const schoolEdit = (input: With<typeof previewEditEducation.input.Type>) =>
  onProfile(editEducation.id, input, (name, ms) =>
    shownOn(
      input.account,
      formPath(name, "education", input.id),
      EDUCATION.school,
      { school: value(EDUCATION.school) },
      ms
    ).pipe(
      Effect.map((shown) =>
        entries.editSchool(name, input, { school: shown.school ?? null }, ms)
      )
    )
  );

export const previewEditEducationLive = implement(
  previewEditEducation,
  schoolEdit
);

export const editEducationLive = implement(editEducation, (input) =>
  Effect.gen(function* saveSchoolEdit() {
    const proof = yield* requirePersonApproval(editEducation);
    return yield* schoolEdit({ ...input, proof });
  })
);

/** How an entry of each list is named in a removal's sentence: its form's fields, in order. */
const NAMED: Record<
  Section,
  { readonly kind: string; readonly by: Readonly<Record<string, string>> }
> = {
  education: { by: { school: EDUCATION.school }, kind: "education" },
  experience: {
    by: { title: EXPERIENCE.title, company: EXPERIENCE.company },
    kind: "role",
  },
  featured: { by: { title: FEATURED.title }, kind: "featured item" },
  skills: { by: { skill: SKILL.name }, kind: "skill" },
};

/** Removing an entry: its form, read to name it, then Delete. */
const removal =
  (fn: string, section: Section) =>
  (input: With<{ readonly account?: string; readonly id: string }>) =>
    onProfile(fn, input, (name, ms) =>
      Effect.gen(function* named() {
        const { by, kind } = NAMED[section];
        const { account, id } = input;
        const fields = Object.fromEntries(
          Object.entries(by).map(([key, css]) => [key, value(css)])
        );
        const shown = yield* shownOn(
          account,
          formPath(name, FORM[section], id),
          Object.values(by)[0] ?? "",
          fields,
          ms
        );
        const label = entry(
          kind,
          id,
          Object.keys(by).map((key) => shown[key])
        );
        return edits.removal(name, FORM[section], id, { fields, label }, ms);
      })
    );

const roleRemoval = removal(removeExperience.id, "experience");

export const previewRemoveExperienceLive = implement(
  previewRemoveExperience,
  roleRemoval
);

export const removeExperienceLive = implement(removeExperience, (input) =>
  Effect.gen(function* saveRoleRemoval() {
    const proof = yield* requirePersonApproval(removeExperience);
    return yield* roleRemoval({ ...input, proof });
  })
);

const schoolRemoval = removal(removeEducation.id, "education");

export const previewRemoveEducationLive = implement(
  previewRemoveEducation,
  schoolRemoval
);

export const removeEducationLive = implement(removeEducation, (input) =>
  Effect.gen(function* saveSchoolRemoval() {
    const proof = yield* requirePersonApproval(removeEducation);
    return yield* schoolRemoval({ ...input, proof });
  })
);

const skillAdded = (input: With<typeof previewAddSkill.input.Type>) =>
  onProfile(addSkill.id, input, (name, ms) =>
    Effect.succeed(edits.skill(name, input.name, ms))
  );

export const previewAddSkillLive = implement(previewAddSkill, skillAdded);

export const addSkillLive = implement(addSkill, (input) =>
  Effect.gen(function* saveSkill() {
    const proof = yield* requirePersonApproval(addSkill);
    return yield* skillAdded({ ...input, proof });
  })
);

const skillRemoval = removal(removeSkill.id, "skills");

export const previewRemoveSkillLive = implement(
  previewRemoveSkill,
  skillRemoval
);

export const removeSkillLive = implement(removeSkill, (input) =>
  Effect.gen(function* saveSkillRemoval() {
    const proof = yield* requirePersonApproval(removeSkill);
    return yield* skillRemoval({ ...input, proof });
  })
);

const openToWork = (input: With<typeof previewSetOpenToWork.input.Type>) =>
  onProfile(setOpenToWork.id, input, (name, ms) =>
    Effect.succeed(edits.openToWork(name, input, ms))
  );

export const previewSetOpenToWorkLive = implement(
  previewSetOpenToWork,
  openToWork
);

export const setOpenToWorkLive = implement(setOpenToWork, (input) =>
  Effect.gen(function* saveOpenToWork() {
    const proof = yield* requirePersonApproval(setOpenToWork);
    return yield* openToWork({ ...input, proof });
  })
);

/**
 * An uploaded file is refused, the route named, before the person is asked: web-sessions uploads
 * nothing, so an approval for it would be spent on a call that can never save.
 */
const noUpload = (item: FeaturedItem) =>
  item.kind === "media"
    ? Effect.fail(new NeedsAnotherRoute(UPLOAD))
    : Effect.void;

const featured = (input: With<typeof previewAddFeatured.input.Type>) =>
  Effect.gen(function* feature() {
    const { item } = input;
    if (item.kind === "media") {
      return yield* new NeedsAnotherRoute(UPLOAD);
    }
    if (item.kind === "post") {
      // A post has its own address: the profile's is not needed.
      return yield* run(addFeatured.id, input, (ms) =>
        Effect.succeed(edits.featuredPost(item.post, ms))
      );
    }
    return yield* onProfile(addFeatured.id, input, (name, ms) =>
      Effect.succeed(edits.featuredLink(name, item, ms))
    );
  });

export const previewAddFeaturedLive = implement(previewAddFeatured, featured);

export const addFeaturedLive = implement(addFeatured, (input) =>
  Effect.gen(function* saveFeatured() {
    yield* noUpload(input.item);
    const proof = yield* requirePersonApproval(addFeatured);
    return yield* featured({ ...input, proof });
  })
);

const featuredRemoval = removal(removeFeatured.id, "featured");

export const previewRemoveFeaturedLive = implement(
  previewRemoveFeatured,
  featuredRemoval
);

export const removeFeaturedLive = implement(removeFeatured, (input) =>
  Effect.gen(function* saveFeaturedRemoval() {
    const proof = yield* requirePersonApproval(removeFeatured);
    return yield* featuredRemoval({ ...input, proof });
  })
);
