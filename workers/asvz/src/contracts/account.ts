/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The rest of a member's own account, as that member: the profile, a lesson's live stream, the
// course waitlist, and the health-insurer confirmation. Each is the call ASVZ's app makes on the
// same page.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";

import {
  ConfirmationRefused,
  NotOffered,
  NotOnWaitlist,
  SignedInFailure,
  UnknownProfileField,
} from "../failures.ts";
import {
  account,
  LessonId,
  optional,
  WaitlistEntry,
  writes,
} from "../shapes.ts";
import type { Plan } from "./refused.ts";

const Fields = Schema.Record(Schema.String, Schema.Json).annotate({
  description:
    "The profile's fields as ASVZ names them, such as its name, address and phone number.",
});

const IdText = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,64}$/u));

export const getProfile = defineFunction({
  description:
    "The member's profile as ASVZ keeps it: name, contact details and the rest its account page shows.",
  error: SignedInFailure,
  id: "asvz::profile::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ profile: Fields }),
  readOnly: true,
});

export const updateProfile = defineFunction({
  description:
    "Changes fields of the member's profile, as its account page's form does: the profile is read, the named fields changed (inside a nested object too, field by field), and the whole sent back; the answer is the profile as ASVZ shows it afterwards. A field the profile does not have is refused, so nothing is invented.",
  error: Schema.Union([SignedInFailure, UnknownProfileField]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::profile::update" }),
  id: "asvz::profile::update",
  input: Schema.Struct({
    account,
    changes: Fields.annotate({
      description:
        "The fields to change and their new values, named as asvz::profile::get names them.",
    }),
  }),
  output: Schema.Struct({ profile: Fields }),
});

const IMAGE =
  "the picture is an image sent as a form upload, and the signed-in route carries JSON calls only.";

export const profilePicture = Object.assign(
  defineFunction({
    description: `Reads or replaces the member's profile picture. Not offered, so it always fails with NotOffered: ${IMAGE}`,
    error: Schema.Union([SignedInFailure, NotOffered]),
    ...writes,
    id: "asvz::profile::picture",
    input: Schema.Struct({ account }),
    output: Schema.Struct({ changed: Schema.Boolean }),
  }),
  {
    plan: {
      capability: "The profile picture",
      reason: IMAGE,
      route:
        "Connect's signed-in web sessions driving the account page's upload, with the image from stock storage",
    } satisfies Plan,
  }
);

export const getLivestream = defineFunction({
  description:
    "Whether a lesson with a live stream is live, about to start or over, and what ASVZ's page needs to show it.",
  error: SignedInFailure,
  id: "asvz::lessons::livestream",
  input: Schema.Struct({ account, lesson_id: LessonId }),
  output: Schema.Struct({
    details: Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        "Everything ASVZ answered, the stream's address included when it is live.",
    }),
    state: Schema.String.annotate({
      description:
        "not_started, starting_soon, live or ended; unknown-<code> otherwise.",
    }),
  }),
  readOnly: true,
});

export const listWaitlist = defineFunction({
  description:
    "The courses the member waits for a place on, with the places free on each now.",
  error: SignedInFailure,
  id: "asvz::registrations::waitlist",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ waiting: Schema.Array(WaitlistEntry) }),
  readOnly: true,
});

export const leaveWaitlist = defineFunction({
  description:
    "Takes the member off a course's waitlist. The id must be an entry of asvz::registrations::waitlist; any other is refused, so a course registration is never cancelled by mistake.",
  error: Schema.Union([SignedInFailure, NotOnWaitlist]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::registrations::leave-waitlist" }),
  id: "asvz::registrations::leave-waitlist",
  input: Schema.Struct({
    account,
    registration_id: IdText.annotate({
      description: "The entry's id from asvz::registrations::waitlist.",
    }),
  }),
  output: Schema.Struct({ left: Schema.Boolean }),
});

export const requestInsuranceConfirmation = defineFunction({
  description:
    "Asks ASVZ for the confirmation of membership and attendance that health insurers take for a refund. ASVZ sends it to the member.",
  error: Schema.Union([SignedInFailure, ConfirmationRefused]),
  ...writes,
  approvalDescribe: describeId({
    id: "asvz::memberships::insurance-confirmation",
  }),
  id: "asvz::memberships::insurance-confirmation",
  input: Schema.Struct({
    account,
    include_details: optional(
      Schema.Boolean,
      "List the lessons attended too, as the page's checkbox does."
    ),
    membership_id: IdText.annotate({
      description: "The person_membership_id from asvz::memberships::list.",
    }),
  }),
  output: Schema.Struct({ requested: Schema.Boolean }),
});
