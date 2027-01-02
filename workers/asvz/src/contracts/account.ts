/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The rest of a member's own account, as that member: the profile, a lesson's live stream, the
// course waitlist, and the health-insurer confirmation. Each is the call ASVZ's app makes on the
// same page.
import { Predicate, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { takesOnly, asked } from "person-approval/line";

import {
  leaveWaitlistLine,
  pictureLine,
  profileLine,
} from "../account-lines.ts";
import {
  ConfirmationRefused,
  NotOffered,
  NotOnWaitlist,
  ProfileChanged,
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
  title: "Show your profile",
  description:
    "The member's profile as ASVZ keeps it: name, contact details and the rest its account page shows.",
  error: SignedInFailure,
  id: "asvz::profile::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ profile: Fields }),
  readOnly: true,
});

/** Whether one of two fields is the other or inside it. */
const isAround = (one: string, other: string) =>
  one === other || one.startsWith(`${other}.`) || other.startsWith(`${one}.`);

/** The input of updateProfile, and the line the person reads. */
export const profileChange = asked(
  Schema.Struct({
    account,
    changes: Schema.Array(
      Schema.Struct({
        field: Schema.NonEmptyString.annotate({
          description:
            "The field, named as asvz::profile::get names it; one inside another by its dotted path, such as address.city.",
        }),
        now: Schema.Json.annotate({ description: "What it holds now." }),
        to: Schema.Json.annotate({ description: "What it is to hold." }),
      })
    )
      .check(
        Schema.isMinLength(1),
        Schema.makeFilter(
          (changes: readonly { readonly field: string }[]) =>
            changes.every(({ field }, index) =>
              changes.every(
                (other, at) =>
                  at === index ||
                  (other.field !== field &&
                    !other.field.startsWith(`${field}.`))
              )
            ),
          { expected: "each field once, and none inside another given" }
        )
      )
      .annotate({ description: "The fields to change." }),
    kept: optional(
      Schema.Struct({
        field: Schema.NonEmptyString,
        text: Schema.NonEmptyString,
      }),
      "A field the change leaves as it is and the text it holds, such as email, so the person reads whose profile it is. Needed when no field gets a text, as for a yes or no."
    ),
  }),
  profileLine,
  // web-sessions sends a change only when a text the person read goes with it.
  ({ changes, kept }) => {
    if (kept === undefined) {
      return changes.some(({ to }) => Predicate.isString(to) && to !== "")
        ? undefined
        : "no field gets a text: name in kept one that stays as it is, such as email, with the text it holds";
    }
    return changes.some(({ field }) => isAround(field, kept.field))
      ? "kept names a field that changes"
      : undefined;
  }
);

export const updateProfile = defineFunction({
  title: "Change your profile",
  description:
    "Changes fields of the member's profile, as its account page's form does: the profile is read, the named fields changed, and the whole sent back; the answer is the profile as ASVZ shows it afterwards. ASVZ writes to the address in it, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), with each field's value now and after. A field the profile does not have is refused (UnknownProfileField), and so is one that holds something else now (ProfileChanged); nothing is changed then. A change that gives no field a text (a yes or no, a number, an emptied field) names in kept a text that stays.",
  error: Schema.Union([
    ...SignedInFailure.members,
    NeedsPersonApproval,
    ProfileChanged,
    UnknownProfileField,
  ]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::profile::update" }),
  id: "asvz::profile::update",
  onBehalf: "sends",
  input: profileChange.input,
  output: Schema.Struct({ profile: Fields }),
});

const IMAGE =
  "the picture is an image sent as a form upload, and the signed-in route carries JSON calls only.";

/** The input of profilePicture, and the line the person reads. */
export const newPicture = asked(Schema.Struct({ account }), pictureLine);

export const profilePicture = Object.assign(
  defineFunction({
    title: "Change your picture (not offered)",
    approvalDescribe: describeId({ id: "asvz::profile::picture" }),
    description: `Replaces the member's profile picture. Not offered, so it always fails with NotOffered: ${IMAGE}`,
    error: Schema.Union([
      ...SignedInFailure.members,
      NeedsPersonApproval,
      NotOffered,
    ]),
    ...writes,
    id: "asvz::profile::picture",
    onBehalf: "sends",
    refuses: IMAGE,
    input: newPicture.input,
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
  title: "Check a lesson's live stream",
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
  title: "List your waitlist places",
  description:
    "The courses the member waits for a place on, with the places free on each now.",
  error: SignedInFailure,
  id: "asvz::registrations::waitlist",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ waiting: Schema.Array(WaitlistEntry) }),
  readOnly: true,
});

/** The input of leaveWaitlist, and the line the person reads. */
export const waitlistExit = asked(
  Schema.Struct({
    account,
    registration_id: IdText.annotate({
      description: "The entry's id from asvz::registrations::waitlist.",
    }),
    starts: Schema.NullOr(Schema.String).annotate({
      description: "When the course starts, as the entry says.",
    }),
    title: Schema.NullOr(Schema.String).annotate({
      description: "The course's title, as the entry says.",
    }),
  }),
  leaveWaitlistLine
);

export const leaveWaitlist = defineFunction({
  title: "Leave a waitlist",
  description:
    "Takes the member off a course's waitlist. ASVZ then no longer emails them when a place is free, and this worker cannot join the list again (the member can, on ASVZ's site), so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise). The id, title and start must be an entry of asvz::registrations::waitlist; any other is refused (NotOnWaitlist), so a course registration is never cancelled by mistake.",
  error: Schema.Union([
    ...SignedInFailure.members,
    NeedsPersonApproval,
    NotOnWaitlist,
  ]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::registrations::leave-waitlist" }),
  id: "asvz::registrations::leave-waitlist",
  onBehalf: "sends",
  input: waitlistExit.input,
  output: Schema.Struct({ left: Schema.Boolean }),
});

export const requestInsuranceConfirmation = defineFunction({
  title: "Ask for the insurance confirmation",
  description:
    "Asks ASVZ for the confirmation of membership and attendance that health insurers take for a refund. ASVZ sends it to the member alone, and refuses when too many were requested already (ConfirmationRefused), so ask for one only when the person wants it.",
  error: Schema.Union([SignedInFailure, ConfirmationRefused]),
  ...writes,
  approvalDescribe: describeId({
    id: "asvz::memberships::insurance-confirmation",
  }),
  id: "asvz::memberships::insurance-confirmation",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      include_details: optional(
        Schema.Boolean,
        "List the lessons attended too, as the page's checkbox does."
      ),
      membership_id: IdText.annotate({
        description: "The person_membership_id from asvz::memberships::list.",
      }),
    })
  ),
  output: Schema.Struct({ requested: Schema.Boolean }),
});
