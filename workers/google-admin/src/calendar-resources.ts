// Calendar resources: rooms and other things people book in Calendar.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.calendars
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  CUSTOMER,
  Done,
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

const fields = {
  buildingId: optional,
  capacity: Schema.optionalKey(Schema.Int),
  featureInstances: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ feature: Schema.Struct({ name: Schema.String }) })
    ).annotate({
      description: "The resource's features, by name, such as a projector.",
    })
  ),
  floorName: optional,
  floorSection: optional,
  resourceCategory: Schema.optionalKey(
    Schema.Literals(["CONFERENCE_ROOM", "OTHER", "CATEGORY_UNKNOWN"])
  ),
  resourceDescription: optional,
  resourceName: optional,
  resourceType: optional,
  userVisibleDescription: optional,
};

export const CalendarResource = Schema.Struct({
  ...fields,
  generatedResourceName: optional,
  resourceEmail: optional,
  resourceId: Schema.String,
});

const ResourceId = Segment.annotate({
  description: "A calendar resource's id.",
});

export const listCalendarResources = defineFunction({
  ...reads,
  description:
    "Lists the Workspace's rooms and other bookable resources, optionally matching a search.",
  error: Failure,
  id: "google-admin::calendar-resources::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(500)),
    order_by: Schema.optionalKey(
      Schema.String.annotate({
        description: "Such as buildingId, capacity desc.",
      })
    ),
    page_token: PageToken,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A search such as resourceCategory=CONFERENCE_ROOM AND capacity>=10.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    resources: Schema.Array(CalendarResource),
  }),
});

export const getCalendarResource = defineFunction({
  ...reads,
  description:
    "Reads one room or other bookable resource, with its calendar address.",
  error: Failure,
  id: "google-admin::calendar-resources::get",
  input: Schema.Struct({ account, resource: ResourceId }),
  output: CalendarResource,
});

export const createCalendarResource = defineFunction({
  ...writes,
  description: "Adds a room or other bookable resource.",
  error: Failure,
  id: "google-admin::calendar-resources::create",
  input: Schema.Struct({
    account,
    resource: Schema.Struct({
      ...fields,
      resourceId: Segment.check(Schema.isMaxLength(64)),
      resourceName: Schema.String,
    }),
  }),
  output: CalendarResource,
});

export const updateCalendarResource = defineFunction({
  ...writes,
  description:
    "Changes a bookable resource's name, building, floor, capacity, features or descriptions. Fields left out stay as they are.",
  error: Failure,
  id: "google-admin::calendar-resources::update",
  input: Schema.Struct({
    account,
    changes: Schema.Struct(fields),
    resource: ResourceId,
  }),
  output: CalendarResource,
});

export const deleteCalendarResource = defineFunction({
  ...writes,
  description: "Removes a room or other bookable resource.",
  error: Failure,
  id: "google-admin::calendar-resources::delete",
  input: Schema.Struct({ account, resource: ResourceId }),
  output: Done,
});

const BASE = `${CUSTOMER}/resources/calendars`;

export const calendarResources = serve(
  implement(listCalendarResources, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: {
          maxResults: input.limit,
          orderBy: input.order_by,
          pageToken: input.page_token,
          query: input.query,
        },
      },
      Schema.Struct({
        items: Schema.optionalKey(Schema.Array(CalendarResource)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("resources", answer.items, answer.nextPageToken)
      )
    )
  ),
  implement(getCalendarResource, (input) =>
    ask(
      {
        account: input.account,
        params: { resource: input.resource },
        path: `${BASE}/{resource}`,
      },
      CalendarResource
    )
  ),
  implement(createCalendarResource, (input) =>
    ask(
      {
        account: input.account,
        body: input.resource,
        method: "POST",
        path: BASE,
      },
      CalendarResource
    )
  ),
  implement(updateCalendarResource, (input) =>
    ask(
      {
        account: input.account,
        body: input.changes,
        method: "PATCH",
        params: { resource: input.resource },
        path: `${BASE}/{resource}`,
      },
      CalendarResource
    )
  ),
  implement(deleteCalendarResource, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { resource: input.resource },
      path: `${BASE}/{resource}`,
    })
  )
);
