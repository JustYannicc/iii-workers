// The Reports API: the audit log of what people and admins did, and usage figures by day.
// https://developers.google.com/workspace/admin/reports/reference/rest/v1/activities/list and
// …/customerUsageReports, …/entityUsageReports, …/userUsageReport
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  ask,
  Failure,
  Json,
  Key,
  listed,
  Most,
  NextPage,
  optional,
  OrgUnitId,
  PageToken,
  prefixedId,
  reads,
  Segment,
} from "./shared.ts";

const REPORTS = "/admin/reports/v1";
export const Activity = Schema.Struct({
  actor: Schema.optionalKey(
    Schema.Struct({
      callerType: optional,
      email: optional,
      profileId: optional,
    })
  ),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: optional,
        parameters: Schema.optionalKey(Schema.Array(Json)),
        type: optional,
      })
    )
  ),
  id: Schema.Struct({
    applicationName: optional,
    customerId: optional,
    time: optional,
    uniqueQualifier: optional,
  }),
  ipAddress: optional,
  ownerDomain: optional,
});

export const UsageReport = Schema.Struct({
  date: optional,
  entity: Schema.optionalKey(
    Schema.Struct({
      customerId: optional,
      entityId: optional,
      profileId: optional,
      type: optional,
      userEmail: optional,
    })
  ),
  parameters: Schema.optionalKey(
    Schema.Array(Json).annotate({
      description: "Name and value pairs, as Google documents per application.",
    })
  ),
});

const Usage = Schema.Struct({
  next_page_token: NextPage,
  reports: Schema.Array(UsageReport),
  warnings: Schema.Array(Json),
});
const GoogleUsage = Schema.Struct({
  nextPageToken: optional,
  usageReports: Schema.optionalKey(Schema.Array(UsageReport)),
  warnings: Schema.optionalKey(Schema.Array(Json)),
});

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
).annotate({
  description:
    "The day, as YYYY-MM-DD in Pacific time; reports lag a few days.",
});
const Parameters = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Only these figures, comma separated, such as gmail:num_emails_sent.",
  })
);
const Filters = Schema.optionalKey(
  Schema.String.annotate({
    description: "Google's filter syntax, such as gmail:num_emails_sent>10.",
  })
);
const Who = Schema.optionalKey(
  Key.annotate({
    description: "One user's id or address; every user unless given.",
  })
);
const Groups = Schema.optionalKey(
  Schema.Array(
    Segment.check(Schema.isPattern(/^(?:id:)?[A-Za-z0-9]+$/u))
  ).annotate({
    description: "Only people in these groups, by the ids groups::get gives.",
  })
);
const Time = Schema.optionalKey(
  Schema.String.annotate({
    description: "An RFC 3339 time, such as 2026-01-31T00:00:00Z.",
  })
);

export const listActivities = defineFunction({
  title: "Read the audit log",
  ...reads,
  description:
    "Reads the audit log of one application (admin, login, drive, gmail, groups, token and more): who did what, when, from where.",
  error: Failure,
  id: "google-admin::reports::activities",
  input: Schema.Struct({
    account,
    actor_ip: optional,
    application: Schema.String.check(Schema.isPattern(/^[a-z_]+$/u)).annotate({
      description:
        "Such as admin, login, drive, gmail, groups, token, calendar, meet.",
    }),
    end: Time,
    event: Schema.optionalKey(
      Schema.String.annotate({
        description: "Only this event, such as CHANGE_PASSWORD.",
      })
    ),
    filters: Schema.optionalKey(
      Schema.String.annotate({
        description: "Event parameter filters, such as doc_id==abc.",
      })
    ),
    groups: Groups,
    limit: Schema.optionalKey(Most(1000)),
    org_unit_id: Schema.optionalKey(OrgUnitId),
    page_token: PageToken,
    start: Time,
    user: Who,
  }),
  output: Schema.Struct({
    activities: Schema.Array(Activity),
    next_page_token: NextPage,
  }),
});

export const customerUsage = defineFunction({
  title: "Show the organization's usage",
  ...reads,
  description:
    "Reads the Workspace's usage figures for one day, across its applications.",
  error: Failure,
  id: "google-admin::reports::customer-usage",
  input: Schema.Struct({
    account,
    date: Day,
    page_token: PageToken,
    parameters: Parameters,
  }),
  output: Usage,
});

export const entityUsage = defineFunction({
  title: "Show the usage of communities",
  ...reads,
  description:
    "Reads usage figures of entities other than users, such as communities, for one day.",
  error: Failure,
  id: "google-admin::reports::entity-usage",
  input: Schema.Struct({
    account,
    date: Day,
    entity: Schema.optionalKey(
      Segment.annotate({
        description: "One entity's id; every one unless given.",
      })
    ),
    entity_type: Schema.Literals(["gplus_communities"]),
    filters: Filters,
    limit: Schema.optionalKey(Most(1000)),
    page_token: PageToken,
    parameters: Parameters,
  }),
  output: Usage,
});

export const userUsage = defineFunction({
  title: "Show usage per user",
  ...reads,
  description:
    "Reads usage figures per user for one day, such as mail sent or Drive files made.",
  error: Failure,
  id: "google-admin::reports::user-usage",
  input: Schema.Struct({
    account,
    date: Day,
    filters: Filters,
    groups: Groups,
    limit: Schema.optionalKey(Most(1000)),
    org_unit_id: Schema.optionalKey(OrgUnitId),
    page_token: PageToken,
    parameters: Parameters,
    user: Who,
  }),
  output: Usage,
});

const usage = (answer: typeof GoogleUsage.Type) =>
  Effect.map(
    listed("reports", answer.usageReports, answer.nextPageToken),
    (page) => ({
      ...page,
      warnings: answer.warnings ?? [],
    })
  );

export const reports = serve(
  implement(listActivities, (input) =>
    ask(
      {
        account: input.account,
        params: {
          application: input.application,
          user: input.user ?? "all",
        },
        path: `${REPORTS}/activity/users/{user}/applications/{application}`,
        query: {
          actorIpAddress: input.actor_ip,
          endTime: input.end,
          eventName: input.event,
          filters: input.filters,
          groupIdFilter: input.groups?.map(prefixedId).join(","),
          maxResults: input.limit,
          orgUnitID:
            input.org_unit_id === undefined
              ? undefined
              : prefixedId(input.org_unit_id),
          pageToken: input.page_token,
          startTime: input.start,
        },
      },
      Schema.Struct({
        items: Schema.optionalKey(Schema.Array(Activity)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("activities", answer.items, answer.nextPageToken)
      )
    )
  ),
  implement(customerUsage, (input) =>
    ask(
      {
        account: input.account,
        params: { date: input.date },
        path: `${REPORTS}/usage/dates/{date}`,
        query: { pageToken: input.page_token, parameters: input.parameters },
      },
      GoogleUsage
    ).pipe(Effect.flatMap(usage))
  ),
  implement(entityUsage, (input) =>
    ask(
      {
        account: input.account,
        params: {
          date: input.date,
          entity: input.entity ?? "all",
          entity_type: input.entity_type,
        },
        path: `${REPORTS}/usage/{entity_type}/{entity}/dates/{date}`,
        query: {
          filters: input.filters,
          maxResults: input.limit,
          pageToken: input.page_token,
          parameters: input.parameters,
        },
      },
      GoogleUsage
    ).pipe(Effect.flatMap(usage))
  ),
  implement(userUsage, (input) =>
    ask(
      {
        account: input.account,
        params: { date: input.date, user: input.user ?? "all" },
        path: `${REPORTS}/usage/users/{user}/dates/{date}`,
        query: {
          filters: input.filters,
          groupIdFilter: input.groups?.map(prefixedId).join(","),
          maxResults: input.limit,
          orgUnitID:
            input.org_unit_id === undefined
              ? undefined
              : prefixedId(input.org_unit_id),
          pageToken: input.page_token,
          parameters: input.parameters,
        },
      },
      GoogleUsage
    ).pipe(Effect.flatMap(usage))
  )
);
