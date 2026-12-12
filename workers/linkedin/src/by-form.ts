// Adding a role or a school through LinkedIn's form, setting its share switch as asked. The worker
// refuses both adds (refusals.ts, SHARE_UNVERIFIED): the switch is read by its `checked`
// attribute, the form's starting default, so its live state is never verified. These serve the
// form path under ids of their own (adds.ts), for the tests (functionsAddingByForm in
// functions.ts); each save asks for the person's approval first, as every change does.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { onProfile, ticked } from "./changes.ts";
import type { With } from "./changes.ts";
import {
  addEducationByForm,
  addExperienceByForm,
  previewAddEducationByForm,
  previewAddExperienceByForm,
} from "./contracts.ts";
import * as entries from "./entries.ts";
import { EDUCATION, EXPERIENCE, formPath, SHARE } from "./pages.ts";
import { shownOn } from "./profile.ts";

const roleByForm = (
  input: With<typeof previewAddExperienceByForm.input.Type>
) =>
  onProfile(addExperienceByForm.id, input, (name, ms) =>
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
      Effect.map((shown) =>
        entries.addRole(
          name,
          input,
          { current: ticked(shown.current), shared: ticked(shown.share) },
          ms
        )
      )
    )
  );

export const previewAddExperienceByFormLive = implement(
  previewAddExperienceByForm,
  roleByForm
);

export const addExperienceByFormLive = implement(addExperienceByForm, (input) =>
  Effect.gen(function* saveRole() {
    const proof = yield* requirePersonApproval(addExperienceByForm);
    return yield* roleByForm({ ...input, proof });
  })
);

const schoolByForm = (
  input: With<typeof previewAddEducationByForm.input.Type>
) =>
  onProfile(addEducationByForm.id, input, (name, ms) =>
    shownOn(
      input.account,
      formPath(name, "education"),
      EDUCATION.school,
      { share: { attr: "checked", css: SHARE } },
      ms
    ).pipe(
      Effect.map((shown) =>
        entries.addSchool(name, input, ticked(shown.share), ms)
      )
    )
  );

export const previewAddEducationByFormLive = implement(
  previewAddEducationByForm,
  schoolByForm
);

export const addEducationByFormLive = implement(addEducationByForm, (input) =>
  Effect.gen(function* saveSchool() {
    const proof = yield* requirePersonApproval(addEducationByForm);
    return yield* schoolByForm({ ...input, proof });
  })
);
