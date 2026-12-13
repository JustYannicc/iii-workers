// The changes: each is previewed by its `::preview` function, then saved by the change itself with
// the same input, whose handler asks for the person's approval of exactly that call before
// anything else (`requirePersonApproval(<contract>)`, person-approval), then builds its write from
// that proof and runs the same steps (approval.ts), with the sentence that says what it changes.
// Forms that need it are read first, so a sentence names the entry as the person knows it and a
// box is ticked only when it is not already. Every run is held to the machine's egress
// (egress.ts): with nowhere to leave from, a preview fails before anything is sent, and so does a
// save, after the approval it asked for is spent. A save whose run failed after Save acted
// (MaybeDone) reads the profile back where it can tell: saved when it shows the change.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import type { MaybeDone } from "web-sessions/site";

import {
  NeedsAnotherRoute,
  OPEN_TO_WORK_OFF,
  UPLOAD,
} from "./another-route.ts";
import { send } from "./approval.ts";
import type { Asked } from "./approval.ts";
import {
  addEducation,
  addExperience,
  addFeatured,
  addSkill,
  editEducation,
  editExperience,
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
} from "./contracts.ts";
import * as edits from "./edits.ts";
import type { Change, Named } from "./edits.ts";
import * as entries from "./entries.ts";
import {
  EDUCATION,
  EXPERIENCE,
  FEATURED,
  FORM,
  formPath,
  SHARE,
  SKILL,
} from "./pages.ts";
import { asAccount, readProfile, shownOn, withVanity } from "./profile.ts";
import { settings } from "./settings.ts";
import type { FeaturedItem, Profile, Section } from "./shapes.ts";
import { value } from "./steps.ts";

type Proof = PersonApproved<ApprovalSpec>;

/**
 * After a MaybeDone, the profile read back: saved when `done` says it shows the change, else the
 * MaybeDone stands, as it does when the profile cannot be read.
 */
const readBack =
  (
    account: string | undefined,
    sections: readonly Section[],
    done: (profile: Profile) => boolean
  ) =>
  (maybe: MaybeDone) =>
    readProfile({ ...asAccount(account), sections }).pipe(
      Effect.mapError(() => maybe),
      Effect.flatMap((profile) =>
        done(profile) ? Effect.void : Effect.fail(maybe)
      )
    );

/**
 * A change on the account's own profile, which needs its address, at the pace the settings say;
 * the account web-sessions runs as is learned with it, and a save is bound to that account.
 */
export const onProfile = <E, R, R2 = never>(
  fn: string,
  input: Asked,
  change: (name: string, ms: number) => Effect.Effect<Change, E, R>,
  proof?: Proof,
  settle?: (maybe: MaybeDone) => Effect.Effect<unknown, MaybeDone, R2>
) =>
  withVanity(input.account, (known) =>
    send(
      fn,
      { account: known.account, asked: input },
      settings.get.pipe(
        Effect.flatMap(({ save_wait_ms }) => change(known.name, save_wait_ms))
      ),
      proof,
      settle
    )
  );

/** Whether a box or switch the form was sent with is on: its `checked` attribute is there. */
export const ticked = (checked: string | null | undefined) =>
  checked !== null && checked !== undefined;

const headline = (input: typeof setHeadline.input.Type, proof?: Proof) =>
  onProfile(
    setHeadline.id,
    input,
    (name, ms) =>
      Effect.succeed(edits.headline(name, input.headline, input.audience, ms)),
    proof,
    readBack(input.account, [], (p) => p.headline === input.headline)
  );

export const previewSetHeadlineLive = implement(previewSetHeadline, (input) =>
  headline(input)
);

export const setHeadlineLive = implement(setHeadline, (input) =>
  Effect.gen(function* saveHeadline() {
    const proof = yield* requirePersonApproval(setHeadline);
    return yield* headline(input, proof);
  })
);

const about = (input: typeof setAbout.input.Type, proof?: Proof) =>
  onProfile(
    setAbout.id,
    input,
    (name, ms) =>
      Effect.succeed(edits.about(name, input.about, input.audience, ms)),
    proof,
    readBack(input.account, [], (p) => p.about === input.about)
  );

export const previewSetAboutLive = implement(previewSetAbout, (input) =>
  about(input)
);

export const setAboutLive = implement(setAbout, (input) =>
  Effect.gen(function* saveAbout() {
    const proof = yield* requirePersonApproval(setAbout);
    return yield* about(input, proof);
  })
);

// ── Roles and schools ────────────────────────────────────────────────────────────────────────

const roleAdd = (input: typeof addExperience.input.Type, proof?: Proof) =>
  onProfile(
    addExperience.id,
    input,
    (name, ms) =>
      shownOn(
        input.account,
        formPath(name, "position"),
        EXPERIENCE.title,
        {
          current: { attr: "checked", css: EXPERIENCE.current },
          share: { attr: "checked", css: SHARE },
        },
        ms
      ).pipe(
        Effect.map((sent) =>
          entries.addRole(
            name,
            input,
            { current: ticked(sent.current), shared: ticked(sent.share) },
            ms
          )
        )
      ),
    proof
  );

export const previewAddExperienceLive = implement(
  previewAddExperience,
  (input) => roleAdd(input)
);

export const addExperienceLive = implement(addExperience, (input) =>
  Effect.gen(function* saveRole() {
    const proof = yield* requirePersonApproval(addExperience);
    return yield* roleAdd(input, proof);
  })
);

const roleEdit = (input: typeof editExperience.input.Type, proof?: Proof) =>
  onProfile(
    editExperience.id,
    input,
    (name, ms) =>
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
        Effect.map((sent) =>
          entries.editRole(
            name,
            input,
            {
              company: sent.company ?? null,
              current: ticked(sent.current),
              title: sent.title ?? null,
            },
            ms
          )
        )
      ),
    proof
  );

export const previewEditExperienceLive = implement(
  previewEditExperience,
  (input) => roleEdit(input)
);

export const editExperienceLive = implement(editExperience, (input) =>
  Effect.gen(function* saveRoleEdit() {
    const proof = yield* requirePersonApproval(editExperience);
    return yield* roleEdit(input, proof);
  })
);

const schoolAdd = (input: typeof addEducation.input.Type, proof?: Proof) =>
  onProfile(
    addEducation.id,
    input,
    (name, ms) =>
      shownOn(
        input.account,
        formPath(name, "education"),
        EDUCATION.school,
        { share: { attr: "checked", css: SHARE } },
        ms
      ).pipe(
        Effect.map((sent) =>
          entries.addSchool(name, input, ticked(sent.share), ms)
        )
      ),
    proof
  );

export const previewAddEducationLive = implement(previewAddEducation, (input) =>
  schoolAdd(input)
);

export const addEducationLive = implement(addEducation, (input) =>
  Effect.gen(function* saveSchool() {
    const proof = yield* requirePersonApproval(addEducation);
    return yield* schoolAdd(input, proof);
  })
);

const schoolEdit = (input: typeof editEducation.input.Type, proof?: Proof) =>
  onProfile(
    editEducation.id,
    input,
    (name, ms) =>
      shownOn(
        input.account,
        formPath(name, "education", input.id),
        EDUCATION.school,
        { school: value(EDUCATION.school) },
        ms
      ).pipe(
        Effect.map((sent) =>
          entries.editSchool(name, input, { school: sent.school ?? null }, ms)
        )
      ),
    proof
  );

export const previewEditEducationLive = implement(
  previewEditEducation,
  (input) => schoolEdit(input)
);

export const editEducationLive = implement(editEducation, (input) =>
  Effect.gen(function* saveSchoolEdit() {
    const proof = yield* requirePersonApproval(editEducation);
    return yield* schoolEdit(input, proof);
  })
);

// ── Removing ─────────────────────────────────────────────────────────────────────────────────

/** How an entry of each list is named: its kind, and the form's field that holds its name. */
const NAMED: Record<Section, Omit<Named, "name">> = {
  education: { css: EDUCATION.school, field: "school", kind: "education" },
  experience: { css: EXPERIENCE.title, field: "title", kind: "role" },
  featured: { css: FEATURED.title, field: "title", kind: "featured item" },
  skills: { css: SKILL.name, field: "name", kind: "skill" },
};

/** What a removal takes: the entry's id, and its name as the person knows it. */
interface Removed {
  readonly account?: string;
  readonly audience: string;
  readonly id: string;
}

/** Removing an entry: its form, Delete, LinkedIn's confirmation; gone from its list once saved. */
const removal =
  <I extends Removed>(
    fn: string,
    section: Section,
    nameOf: (input: I) => string
  ) =>
  (input: I, proof?: Proof) =>
    onProfile(
      fn,
      input,
      (name, ms) =>
        Effect.succeed(
          edits.removal(
            name,
            FORM[section],
            input.id,
            { ...NAMED[section], name: nameOf(input) },
            input.audience,
            ms
          )
        ),
      proof,
      readBack(
        input.account,
        [section],
        (p) => !(p[section] ?? []).some((entry) => entry.id === input.id)
      )
    );

const roleRemoval = removal(
  removeExperience.id,
  "experience",
  (input: typeof removeExperience.input.Type) => input.title
);

export const previewRemoveExperienceLive = implement(
  previewRemoveExperience,
  (input) => roleRemoval(input)
);

export const removeExperienceLive = implement(removeExperience, (input) =>
  Effect.gen(function* saveRoleRemoval() {
    const proof = yield* requirePersonApproval(removeExperience);
    return yield* roleRemoval(input, proof);
  })
);

const schoolRemoval = removal(
  removeEducation.id,
  "education",
  (input: typeof removeEducation.input.Type) => input.school
);

export const previewRemoveEducationLive = implement(
  previewRemoveEducation,
  (input) => schoolRemoval(input)
);

export const removeEducationLive = implement(removeEducation, (input) =>
  Effect.gen(function* saveSchoolRemoval() {
    const proof = yield* requirePersonApproval(removeEducation);
    return yield* schoolRemoval(input, proof);
  })
);

// ── Skills, open to work, featured ───────────────────────────────────────────────────────────

const skillAdded = (input: typeof addSkill.input.Type, proof?: Proof) =>
  onProfile(
    addSkill.id,
    input,
    (name, ms) =>
      Effect.succeed(edits.skill(name, input.name, input.audience, ms)),
    proof,
    readBack(input.account, ["skills"], (p) =>
      (p.skills ?? []).some((s) => s.name === input.name)
    )
  );

export const previewAddSkillLive = implement(previewAddSkill, (input) =>
  skillAdded(input)
);

export const addSkillLive = implement(addSkill, (input) =>
  Effect.gen(function* saveSkill() {
    const proof = yield* requirePersonApproval(addSkill);
    return yield* skillAdded(input, proof);
  })
);

const skillRemoval = removal(
  removeSkill.id,
  "skills",
  (input: typeof removeSkill.input.Type) => input.name
);

export const previewRemoveSkillLive = implement(previewRemoveSkill, (input) =>
  skillRemoval(input)
);

export const removeSkillLive = implement(removeSkill, (input) =>
  Effect.gen(function* saveSkillRemoval() {
    const proof = yield* requirePersonApproval(removeSkill);
    return yield* skillRemoval(input, proof);
  })
);

/**
 * Turning Open to work off is refused, the route named, before the person is asked: the form
 * shows nothing that reads as the call's own words when it deletes it, so a save could never be
 * held to what the person approved.
 */
const onlyOn = (input: { readonly open: boolean }) =>
  input.open
    ? Effect.void
    : Effect.fail(new NeedsAnotherRoute(OPEN_TO_WORK_OFF));

const openToWork = (input: typeof setOpenToWork.input.Type, proof?: Proof) =>
  onProfile(
    setOpenToWork.id,
    input,
    (name, ms) =>
      Effect.succeed(
        edits.openToWork(
          name,
          {
            titles: input.titles,
            // The input's check makes a visibility required to turn it on.
            visibility: input.visibility ?? "recruiters_only",
          },
          ms
        )
      ),
    proof
  );

export const previewSetOpenToWorkLive = implement(
  previewSetOpenToWork,
  (input) =>
    Effect.gen(function* previewOpenToWork() {
      yield* onlyOn(input);
      return yield* openToWork(input);
    })
);

export const setOpenToWorkLive = implement(setOpenToWork, (input) =>
  Effect.gen(function* saveOpenToWork() {
    yield* onlyOn(input);
    const proof = yield* requirePersonApproval(setOpenToWork);
    return yield* openToWork(input, proof);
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

const featured = (input: typeof addFeatured.input.Type, proof?: Proof) =>
  Effect.gen(function* feature() {
    const { audience, item } = input;
    if (item.kind === "media") {
      return yield* new NeedsAnotherRoute(UPLOAD);
    }
    // A post has its own address; the profile's is learned anyway, with the account a save binds.
    return yield* onProfile(
      addFeatured.id,
      input,
      (name, ms) =>
        Effect.succeed(
          item.kind === "post"
            ? edits.featuredPost(item.post, audience, ms)
            : edits.featuredLink(name, item, audience, ms)
        ),
      proof
    );
  });

export const previewAddFeaturedLive = implement(previewAddFeatured, (input) =>
  featured(input)
);

export const addFeaturedLive = implement(addFeatured, (input) =>
  Effect.gen(function* saveFeatured() {
    yield* noUpload(input.item);
    const proof = yield* requirePersonApproval(addFeatured);
    return yield* featured(input, proof);
  })
);

const featuredRemoval = removal(
  removeFeatured.id,
  "featured",
  (input: typeof removeFeatured.input.Type) => input.title
);

export const previewRemoveFeaturedLive = implement(
  previewRemoveFeatured,
  (input) => featuredRemoval(input)
);

export const removeFeaturedLive = implement(removeFeatured, (input) =>
  Effect.gen(function* saveFeaturedRemoval() {
    const proof = yield* requirePersonApproval(removeFeatured);
    return yield* featuredRemoval(input, proof);
  })
);
