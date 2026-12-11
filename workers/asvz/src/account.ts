// The rest of a member's own account: the profile, a lesson's live stream, the course waitlist
// and the health-insurer confirmation. Each is the call ASVZ's app makes on the same page, sent
// as the account through the signed-in door, in turn.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  ConfirmationRefused,
  getLivestream,
  getProfile,
  leaveWaitlist,
  listWaitlist,
  NotOffered,
  NotOnWaitlist,
  profilePicture,
  requestInsuranceConfirmation,
  UnknownProfileField,
  updateProfile,
} from "./contracts.ts";
import { accepted, written } from "./http.ts";
import { asMember } from "./member.ts";
import {
  CONFIRMATION_REFUSALS,
  itemsOf,
  listAnswer,
  RawConfirmation,
  RawLivestream,
  RawWaitlistEntry,
  STREAM_STATES,
  waitlistEntryOf,
} from "./raw.ts";

const Fields = Schema.Record(Schema.String, Schema.Json);

// ASVZ's app reads the profile bare, not wrapped in `data` as it reads a lesson.
const readProfile = (account: string | undefined) =>
  asMember(account, {
    method: "GET",
    path: "/MemberPerson",
    site: "schalter",
  }).pipe(Effect.flatMap(accepted(Fields)));

export const getProfileLive = implement(getProfile, ({ account }) =>
  readProfile(account).pipe(Effect.map((profile) => ({ profile })))
);

type Json = typeof Schema.Json.Type;

const isFields = (
  value: Json | undefined
): value is Readonly<Record<string, Json>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The profile with `changes` applied field by field, nested objects included, and the names of
 * changed fields the profile does not have.
 */
const merged = (
  current: Readonly<Record<string, Json>>,
  changes: Readonly<Record<string, Json>>,
  at = ""
): {
  readonly profile: Readonly<Record<string, Json>>;
  readonly unknown: readonly string[];
} => {
  const profile: Record<string, Json> = { ...current };
  const unknown: string[] = [];
  for (const [field, value] of Object.entries(changes)) {
    const name = `${at}${field}`;
    const before = current[field];
    if (!Object.hasOwn(current, field)) {
      unknown.push(name);
    } else if (isFields(before) && isFields(value)) {
      const inner = merged(before, value, `${name}.`);
      profile[field] = inner.profile;
      unknown.push(...inner.unknown);
    } else {
      profile[field] = value;
    }
  }
  return { profile, unknown };
};

/** Every field of the profile by its dotted path, nested ones included. */
const paths = (
  fields: Readonly<Record<string, Json>>,
  at = ""
): readonly string[] =>
  Object.entries(fields).flatMap(([field, value]) =>
    isFields(value) ? paths(value, `${at}${field}.`) : [`${at}${field}`]
  );

export const updateProfileLive = implement(
  updateProfile,
  ({ account, changes }) =>
    Effect.gen(function* updating() {
      const log = yield* EvlogLogger;
      const current = yield* readProfile(account);
      const { profile, unknown } = merged(current, changes);
      if (unknown.length > 0) {
        return yield* new UnknownProfileField({
          fields: [...unknown],
          known: paths(current),
        });
      }
      // The whole profile goes back, as the page's form sends it.
      yield* asMember(account, {
        body: profile,
        method: "PUT",
        path: "/MemberPerson",
        site: "schalter",
      }).pipe(
        Effect.flatMap(
          written(
            "changing the profile",
            "asvz::profile::get shows the profile as it is"
          )
        )
      );
      log.set({ profile: { changed: Object.keys(changes) } });
      // What ASVZ keeps now, not what was sent; if it cannot be read back, the change still
      // happened, and what was sent is the best answer.
      return {
        profile: yield* readProfile(account).pipe(
          Effect.tapError((failed) =>
            Effect.logWarning(`changed, but not read back: ${failed.message}`)
          ),
          Effect.orElseSucceed(() => profile)
        ),
      };
    })
);

export const profilePictureLive = implement(profilePicture, () =>
  Effect.fail(new NotOffered(profilePicture.plan))
);

export const getLivestreamLive = implement(
  getLivestream,
  ({ account, lesson_id }) =>
    asMember(account, {
      method: "GET",
      path: `/Lessons/${lesson_id}/livestream`,
      site: "schalter",
    }).pipe(
      Effect.flatMap(accepted(Schema.Record(Schema.String, Schema.Json))),
      Effect.flatMap((details) =>
        accepted(RawLivestream)({ body: details, status: 200 }).pipe(
          Effect.map(({ status }) => ({
            details,
            state:
              (STREAM_STATES as Record<number, string>)[status] ??
              `unknown-${status}`,
          }))
        )
      )
    )
);

export const listWaitlistLive = implement(listWaitlist, ({ account }) =>
  waitlist(account).pipe(Effect.map((waiting) => ({ waiting })))
);

const waitlist = (account: string | undefined) =>
  asMember(account, {
    method: "GET",
    path: "/Registrations/Status/WaitList",
    site: "schalter",
  }).pipe(
    Effect.flatMap(accepted(listAnswer(RawWaitlistEntry))),
    Effect.map((answer) => itemsOf(answer).map(waitlistEntryOf))
  );

export const leaveWaitlistLive = implement(
  leaveWaitlist,
  ({ account, registration_id }) =>
    Effect.gen(function* leaving() {
      // Only an entry of the waitlist: the same call on a course registration would cancel it.
      const entries = yield* waitlist(account);
      if (!entries.some((entry) => entry.id === registration_id)) {
        return yield* new NotOnWaitlist({ registration_id });
      }
      yield* asMember(account, {
        method: "PUT",
        path: `/Registrations/${encodeURIComponent(registration_id)}/Deleted`,
        site: "schalter",
      }).pipe(
        Effect.flatMap(
          written(
            "leaving the waitlist",
            "asvz::registrations::waitlist shows whether it still holds"
          )
        )
      );
      return { left: true };
    })
);

export const requestInsuranceConfirmationLive = implement(
  requestInsuranceConfirmation,
  ({ account, include_details, membership_id }) =>
    Effect.gen(function* requesting() {
      const answer = yield* asMember(account, {
        body: { includeDetails: include_details ?? false },
        method: "POST",
        path: `/Memberships/${encodeURIComponent(membership_id)}/HealthInsuranceSummary/Request`,
        site: "schalter",
      }).pipe(
        Effect.flatMap(
          written(
            "asking for the confirmation",
            "ASVZ sends it to the member when it was taken; ask again later"
          )
        ),
        Effect.flatMap((body) =>
          accepted(RawConfirmation)({ body, status: 200 })
        )
      );
      if (answer.responseType !== 1) {
        return yield* new ConfirmationRefused({
          reason:
            (CONFIRMATION_REFUSALS as Record<number, string>)[
              answer.responseType
            ] ?? `ASVZ answered ${answer.responseType}`,
        });
      }
      return { requested: true };
    })
);
