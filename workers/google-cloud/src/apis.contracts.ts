// Keeping the APIs our Google services need switched on in the OAuth app's own project: run it now,
// read how it stands, and the observers' target that asks for another look.
import { AccountLabel, ServiceUnavailable } from "connect/service-contract";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

const Apis = Schema.Array(Schema.String);

const why = {
  reason: Schema.String.annotate({
    description: "Why, in connect's or this worker's words, never Google's.",
  }),
  status: Schema.optionalKey(
    Schema.Int.annotate({ description: "The HTTP status Google answered." })
  ),
  code: Schema.optionalKey(
    Schema.String.annotate({
      description: "Google's machine code, such as PERMISSION_DENIED.",
    })
  ),
};

/** Why Google, or connect before it, did not do what was asked. */
export const RefusalKind = Schema.Literals([
  "not_allowed",
  "sign_in_needed",
  "refused",
  "failed",
]);

export const ProjectApis = Schema.Struct({
  project_number: Schema.String.annotate({
    description:
      "The Google Cloud project of the OAuth app people sign in through.",
  }),
  outcome: Schema.Literals([
    "all_on",
    "switching_on",
    "incomplete",
    "no_account",
    "unavailable",
  ]).annotate({
    description:
      "all_on: every API our Google services need is on. switching_on: Google accepted the rest and is not finished. incomplete: Google refused to switch on those in refused, or did not say whether it did. no_account: no connected account may change this project; a person has to act. unavailable: Google or a sign-in did not answer; it is tried again.",
  }),
  message: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "One sentence for the person, whenever the outcome is not all_on.",
    })
  ),
  already_on: Apis,
  switched_on: Apis.annotate({
    description:
      "What this look switched on. With read_first false, some may have been on already.",
  }),
  switching_on: Apis.annotate({
    description: "Accepted by Google and not finished within the wait.",
  }),
  refused: Schema.Array(Schema.Struct({ api: Schema.String, ...why })).annotate(
    {
      description:
        "What Google did not confirm to be on, and why. Without a status, or with one under 400 or from 500 on, it may be on all the same: the next look reads it.",
    }
  ),
  read_first: Schema.Boolean.annotate({
    description:
      "Whether the account could read which APIs were on. When false, everything needed was asked for.",
  }),
  accounts: Schema.Array(
    Schema.Struct({
      account: AccountLabel,
      result: Schema.Literals(["used", ...RefusalKind.literals]),
      ...why,
      reason: Schema.optionalKey(why.reason),
    })
  ).annotate({
    description:
      "The accounts tried, in order: each one passed over with why, then the one used.",
  }),
  checked_at: Schema.String.annotate({
    description: "When Google was last asked, in ISO 8601 UTC.",
  }),
});

export const Report = Schema.Struct({
  message: Schema.optionalKey(
    Schema.String.annotate({
      description: "Why there is no project here, when there is none.",
    })
  ),
  projects: Schema.Array(ProjectApis).annotate({
    description: "One per Google OAuth app's project.",
  }),
});

export const ensureApis = defineFunction({
  title: "Switch on the Google services needed",
  ...writes,
  readOnly: false,
  onBehalf: "nobody_else",
  id: "google-cloud::apis::ensure",
  description:
    "Switches on, now, every Google API the Google services registered with Connect need, in the project of each Google OAuth app Connect has. Runs by itself after a sign-in, when a Google service appears and on a schedule, so call it only to retry at once.",
  error: ServiceUnavailable,
  input: takesOnly(Schema.Struct({})),
  output: Report,
});

export const statusApis = defineFunction({
  title: "Check the Google services needed",
  ...reads,
  id: "google-cloud::apis::status",
  description:
    "Says how the last look at the needed Google APIs ended, per project, without asking Google.",
  error: ServiceUnavailable,
  input: Schema.Struct({}),
  output: Report,
});

export const lookAgain = defineFunction({
  id: "google-cloud::apis::look-again",
  description:
    "Asks for another look at the needed Google APIs in a few seconds. It observes connect's account changes and service registrations; agents do not call it.",
  // Nothing of either event is read: what is needed is asked of connect.
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ asked: Schema.Boolean }),
  // Not private: the engine refuses to deliver an observation to a private function. Agents are
  // denied it in iii-permissions.yaml.
});
