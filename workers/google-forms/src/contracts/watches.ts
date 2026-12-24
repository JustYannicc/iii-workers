/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Watches: Google tells a Cloud Pub/Sub topic when a form or its answers change. A watch belongs
// to the Google Cloud project of the OAuth app the accounts sign in with, and lasts seven days
// unless renewed.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "../asks.ts";
import { account, Failure, formId } from "./shared.ts";

const EventType = Schema.Literals(["schema", "responses"]).annotate({
  description:
    "schema: the form's questions or settings changed; responses: someone sent answers.",
});

export const Watch = Schema.Struct({
  created_at: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String).annotate({
    description:
      "Why delivery last failed: PROJECT_NOT_AUTHORIZED or NO_USER_ACCESS end it; OTHER_ERRORS may pass, and renewing clears it.",
  }),
  event_type: Schema.NullOr(EventType),
  expires_at: Schema.NullOr(Schema.String).annotate({
    description: "Seven days after it was made or last renewed.",
  }),
  id: Schema.String,
  state: Schema.NullOr(Schema.String).annotate({
    description:
      "ACTIVE, or SUSPENDED until the error clears and it is renewed.",
  }),
  topic: Schema.NullOr(Schema.String),
});
export type Watch = typeof Watch.Type;

/** The account Google publishes a form's notices as. */
// check-public: allow-next-line Google's documented Forms notification account
const NOTIFIER = "forms-notifications@system.gserviceaccount.com";

const watchId = Id.annotate({
  description: "The watch's id, from google-forms::watches::list.",
});

export const createWatch = defineFunction({
  ...writes,
  description: `Asks Google to tell a Cloud Pub/Sub topic whenever a Google Form changes or gets answers, for seven days. The topic must exist in the Google Cloud project of the OAuth app the accounts sign in with, and let ${NOTIFIER} publish. For one form and event type, each account may have one watch, the app's project 20, and the form 50 across every project.`,
  error: WriteFailure,
  id: "google-forms::watches::create",
  input: Schema.Struct({
    account,
    event_type: EventType,
    form_id: formId,
    topic: Schema.String.check(
      Schema.isPattern(/^projects\/[^/]+\/topics\/[^/]+$/u)
    ).annotate({
      description:
        "The topic's full name, such as projects/my-project/topics/form-events.",
    }),
    watch_id: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-z0-9-]{4,63}$/u)).annotate({
        description:
          "An id of your own: 4 to 63 lowercase letters, digits and dashes. Google makes one up when left out.",
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Watch,
});

export const listWatches = defineFunction({
  ...reads,
  description:
    "Lists the watches the OAuth app's Cloud project has on a Google Form, every connected account's.",
  error: Failure,
  id: "google-forms::watches::list",
  input: Schema.Struct({ account, form_id: formId }),
  output: Schema.Struct({ watches: Schema.Array(Watch) }),
});

export const renewWatch = defineFunction({
  ...writes,
  description:
    "Renews a watch on a Google Form for seven more days and makes it active again; a suspended one renews only once its error has cleared. An expired one is gone (404): create it again.",
  error: WriteFailure,
  id: "google-forms::watches::renew",
  input: Schema.Struct({ account, form_id: formId, watch_id: watchId }),
  onBehalf: "nobody_else",
  output: Watch,
});

export const deleteWatch = defineFunction({
  ...writes,
  description:
    "Deletes a watch on a Google Form: Google stops telling its topic.",
  error: WriteFailure,
  id: "google-forms::watches::delete",
  input: Schema.Struct({ account, form_id: formId, watch_id: watchId }),
  keeps:
    "Nothing of the form goes, and google-forms::watches::create makes such a watch again.",
  onBehalf: "nobody_else",
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
