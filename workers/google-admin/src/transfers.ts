// The Data Transfer API: hand one user's Drive files, calendars and more to another, such as
// before deleting the first. https://developers.google.com/workspace/admin/data-transfer/reference/rest/v1
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  ask,
  Failure,
  listed,
  Most,
  NextPage,
  optional,
  PageToken,
  reads,
  Segment,
  writes,
} from "./shared.ts";

const TRANSFER = "/admin/datatransfer/v1";
const Param = Schema.Struct({
  key: Schema.String,
  value: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const Application = Schema.Struct({
  id: Schema.String,
  name: optional,
  transferParams: Schema.optionalKey(Schema.Array(Param)),
});

export const DataTransfer = Schema.Struct({
  applicationDataTransfers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        applicationId: Schema.String,
        applicationTransferParams: Schema.optionalKey(Schema.Array(Param)),
        applicationTransferStatus: optional,
      })
    )
  ),
  id: optional,
  newOwnerUserId: Schema.String,
  oldOwnerUserId: Schema.String,
  overallTransferStatusCode: optional,
  requestTime: optional,
});

const UserId = Schema.String.check(Schema.isPattern(/^[0-9]+$/u)).annotate({
  description: "A user's id (not address), as users::get gives.",
});

export const listApplications = defineFunction({
  ...reads,
  description:
    "Lists the applications whose data can be transferred between users, with the choices each takes.",
  error: Failure,
  id: "google-admin::transfers::applications::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(500)),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    applications: Schema.Array(Application),
    next_page_token: NextPage,
  }),
});

export const getApplication = defineFunction({
  ...reads,
  description:
    "Reads one application whose data can be transferred, with its choices.",
  error: Failure,
  id: "google-admin::transfers::applications::get",
  input: Schema.Struct({ account, application: Segment }),
  output: Application,
});

export const listTransfers = defineFunction({
  ...reads,
  description:
    "Lists data transfers, optionally from or to one user or by status.",
  error: Failure,
  id: "google-admin::transfers::list",
  input: Schema.Struct({
    account,
    from: Schema.optionalKey(UserId),
    limit: Schema.optionalKey(Most(500)),
    page_token: PageToken,
    status: optional,
    to: Schema.optionalKey(UserId),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    transfers: Schema.Array(DataTransfer),
  }),
});

export const getTransfer = defineFunction({
  ...reads,
  description: "Reads one data transfer and how far it got.",
  error: Failure,
  id: "google-admin::transfers::get",
  input: Schema.Struct({ account, transfer: Segment }),
  output: DataTransfer,
});

export const createTransfer = defineFunction({
  ...writes,
  description:
    "Transfers ownership of one user's data in the applications given (such as Drive files and calendars) to another user, such as before deleting the first.",
  error: Failure,
  id: "google-admin::transfers::create",
  input: Schema.Struct({
    account,
    applications: Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({ description: "An application's id." }),
        params: Schema.optionalKey(
          Schema.Array(Param).annotate({
            description:
              "Choices the application takes, such as PRIVACY_LEVEL: [SHARED, PRIVATE].",
          })
        ),
      })
    ).check(Schema.isMinLength(1)),
    from: UserId,
    to: UserId,
  }),
  output: DataTransfer,
});

export const transfers = serve(
  implement(listApplications, (input) =>
    ask(
      {
        account: input.account,
        path: `${TRANSFER}/applications`,
        query: { maxResults: input.limit, pageToken: input.page_token },
      },
      Schema.Struct({
        applications: Schema.optionalKey(Schema.Array(Application)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("applications", answer.applications, answer.nextPageToken)
      )
    )
  ),
  implement(getApplication, (input) =>
    ask(
      {
        account: input.account,
        params: { application: input.application },
        path: `${TRANSFER}/applications/{application}`,
      },
      Application
    )
  ),
  implement(listTransfers, (input) =>
    ask(
      {
        account: input.account,
        path: `${TRANSFER}/transfers`,
        query: {
          maxResults: input.limit,
          newOwnerUserId: input.to,
          oldOwnerUserId: input.from,
          pageToken: input.page_token,
          status: input.status,
        },
      },
      Schema.Struct({
        dataTransfers: Schema.optionalKey(Schema.Array(DataTransfer)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("transfers", answer.dataTransfers, answer.nextPageToken)
      )
    )
  ),
  implement(getTransfer, (input) =>
    ask(
      {
        account: input.account,
        params: { transfer: input.transfer },
        path: `${TRANSFER}/transfers/{transfer}`,
      },
      DataTransfer
    )
  ),
  implement(createTransfer, (input) =>
    ask(
      {
        account: input.account,
        body: {
          applicationDataTransfers: input.applications.map((each) => ({
            applicationId: each.id,
            ...(each.params === undefined
              ? {}
              : { applicationTransferParams: each.params }),
          })),
          newOwnerUserId: input.to,
          oldOwnerUserId: input.from,
        },
        method: "POST",
        path: `${TRANSFER}/transfers`,
      },
      DataTransfer
    )
  )
);
