// The rest of a member's own account: the profile, a lesson's live stream, the course waitlist
// and the health-insurer confirmation. Each is the call ASVZ's app makes on the same page, sent
// as the account through the signed-in door, in turn.
import { isDeepStrictEqual } from "node:util";

import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, failureName, implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import {
  ConfirmationRefused,
  getLivestream,
  getProfile,
  leaveWaitlist,
  listWaitlist,
  NotOffered,
  NotOnWaitlist,
  ProfileChanged,
  profilePicture,
  requestInsuranceConfirmation,
  UnknownProfileField,
  updateProfile,
} from "./contracts.ts";
import { accepted, written } from "./http.ts";
import { asMember, notBuilt, readProfile, sendApproved } from "./member.ts";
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
import { accountFor } from "./session.ts";
import { API_PATH, asvzKit } from "./site.ts";

export const getProfileLive = implement(getProfile, ({ account }) =>
  readProfile(account).pipe(Effect.map((profile) => ({ profile })))
);

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;

const isFields = (value: Json | undefined): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a field holds by its dotted path; undefined when the profile has no such field. */
const heldIn = (profile: Fields, field: string): Json | undefined => {
  let here: Json | undefined = profile;
  for (const name of field.split(".")) {
    here = isFields(here) && Object.hasOwn(here, name) ? here[name] : undefined;
  }
  return here;
};

/** The profile with one field, by its path, holding `to`. */
const withField = (
  profile: Fields,
  [name = "", ...rest]: readonly string[],
  to: Json
): Fields => {
  const inner = profile[name];
  return {
    ...profile,
    [name]:
      rest.length > 0 && isFields(inner) ? withField(inner, rest, to) : to,
  };
};

/** Where a field is in the body, as a JSON pointer. */
const pointerTo = (field: string) =>
  `/${field
    .split(".")
    .map((name) => name.replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("/")}`;

/** Every field of the profile by its dotted path, nested ones included. */
const paths = (fields: Fields, at = ""): readonly string[] =>
  Object.entries(fields).flatMap(([field, value]) =>
    isFields(value) ? paths(value, `${at}${field}.`) : [`${at}${field}`]
  );

export const updateProfileLive = implement(
  updateProfile,
  ({ account, changes, kept }) =>
    Effect.gen(function* updating() {
      const proof = yield* requirePersonApproval(updateProfile);
      const log = yield* EvlogLogger;
      const current = yield* readProfile(account);
      const stays =
        kept === undefined ? [] : [{ field: kept.field, now: kept.text }];
      const named = [...changes, ...stays];
      const unknown = named.filter(
        ({ field }) => heldIn(current, field) === undefined
      );
      if (unknown.length > 0) {
        return yield* new UnknownProfileField({
          fields: unknown.map(({ field }) => field),
          known: paths(current),
        });
      }
      const moved = named.filter(
        ({ field, now }) => !isDeepStrictEqual(heldIn(current, field), now)
      );
      if (moved.length > 0) {
        return yield* new ProfileChanged({
          fields: moved.map(({ field }) => field),
        });
      }
      // The whole profile goes back, as the page's form sends it.
      let profile: Fields = current;
      for (const { field, to } of changes) {
        profile = withField(profile, field.split("."), to);
      }
      // web-sessions wants one bound place that is a text: whose profile it is, or the first new one.
      const text =
        kept?.field ??
        changes.find(({ to }) => Predicate.isString(to) && to !== "")?.field;
      const intent = yield* asvzKit
        .approvedJson(proof, {
          account: yield* accountFor(account),
          binds: Object.fromEntries([
            ...changes.map(({ field, to }) => [pointerTo(field), to] as const),
            ...stays.map(({ field, now }) => [pointerTo(field), now] as const),
          ]),
          body: profile,
          method: "PUT",
          path: `${API_PATH}/MemberPerson`,
          // The contract holds a call to at least one text.
          terms: { recipient: pointerTo(text ?? "") },
        })
        .pipe(notBuilt(account));
      yield* sendApproved(
        { method: "PUT", path: "/MemberPerson", site: "schalter" },
        intent
      ).pipe(
        Effect.flatMap(
          written(
            "changing the profile",
            "asvz::profile::get shows the profile as it is"
          )
        )
      );
      log.set({ profile: { changed: changes.map(({ field }) => field) } });
      // What ASVZ keeps now, not what was sent; if it cannot be read back, the change still
      // happened, and what was sent is the best answer.
      return {
        profile: yield* readProfile(account).pipe(
          Effect.tapError((failed) =>
            Effect.logWarning(
              `changed, but not read back: ${failureName(failed)}`
            )
          ),
          Effect.orElseSucceed(() => profile)
        ),
      };
    })
);

export const profilePictureLive = implement(
  profilePicture,
  refusing(profilePicture, () => new NotOffered(profilePicture.plan))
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
  ({ account, registration_id, starts, title }) =>
    Effect.gen(function* leaving() {
      const proof = yield* requirePersonApproval(leaveWaitlist);
      const intent = yield* asvzKit
        .approvedJson(proof, {
          account: yield* accountFor(account),
          binds: { "{registration}": registration_id },
          method: "PUT",
          params: { registration: registration_id },
          path: `${API_PATH}/Registrations/{registration}/Deleted`,
          terms: { recipient: "{registration}" },
        })
        .pipe(notBuilt(account));
      // Only an entry of the waitlist: the same call on a course registration would cancel it.
      const entries = yield* waitlist(intent.request.account);
      const entry = entries.find(({ id }) => id === registration_id);
      if (entry?.title !== title || entry.starts !== starts) {
        return yield* new NotOnWaitlist({ registration_id });
      }
      yield* sendApproved(
        {
          method: "PUT",
          path: `/Registrations/${encodeURIComponent(registration_id)}/Deleted`,
          site: "schalter",
        },
        intent
      ).pipe(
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
      // A read can renew an expired session. The POST may only be sent once.
      yield* readProfile(account);
      const answer = yield* asMember(account, {
        body: { includeDetails: include_details ?? false },
        method: "POST",
        path: `/Memberships/${encodeURIComponent(membership_id)}/HealthInsuranceSummary/Request`,
        site: "schalter",
      }).pipe(
        Effect.flatMap(
          written(
            "asking for the confirmation",
            "ASVZ sends it to the member when it was taken: look whether it came before asking again"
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
