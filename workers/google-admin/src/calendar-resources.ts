// Calendar resources: rooms and other things people book in Calendar.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.calendars
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  asks,
  Before,
  changesSomething,
  givesWhatIsNew,
  goneFrom,
  HANDS_BACK,
  newIn,
  now,
  orOnlyNew,
  saysWhatGoes,
  showsWhole,
} from "./asks.ts";
import {
  createRoomLine,
  deleteRoomLine,
  updateRoomLine,
} from "./lines/workspace.ts";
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
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead, onlyGoes, replaced } from "./there.ts";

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

const onResource = {
  resource: ResourceId,
  resource_name_now: now("The resource's name: resourceName"),
};

export const listCalendarResources = defineFunction({
  title: "List rooms and resources",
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
  title: "Show a room or resource",
  ...reads,
  description:
    "Reads one room or other bookable resource, with its calendar address.",
  error: Failure,
  id: "google-admin::calendar-resources::get",
  input: Schema.Struct({ account, resource: ResourceId }),
  output: CalendarResource,
});

export const createCalendarResource = defineFunction({
  title: "Add a room or resource",
  ...asks(
    "google-admin::calendar-resources::create",
    "Adds a room or other bookable resource, for everyone to book."
  ),
  input: Schema.Struct({
    account,
    resource: Schema.Struct({
      ...fields,
      resourceId: Segment.check(Schema.isMaxLength(64)),
      resourceName: Schema.String,
    }),
  }).check(showsWhole(createRoomLine)),
  output: CalendarResource,
});
export const describeCreateCalendarResource = describeContract(
  createCalendarResource
);

export const updateCalendarResource = defineFunction({
  title: "Change a room or resource",
  ...asks(
    "google-admin::calendar-resources::update",
    `Changes a bookable resource's name, building, floor, capacity, features or descriptions. Fields left out stay as they are. featureInstances is the whole list: every feature that stays is in it, and features_gone names the others. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    changes: Schema.Struct(fields),
    features_gone: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: goneFrom("featureInstances", "the names of its features"),
      })
    ),
    features_new: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: newIn("featureInstances"),
      })
    ),
    ...onResource,
  }).check(
    showsWhole(updateRoomLine, orOnlyNew("features_new")),
    givesWhatIsNew(
      ({ changes, features_new }) => ({
        added: features_new,
        given: changes.featureInstances?.map(({ feature }) => feature.name),
      }),
      "changes.featureInstances and features_new"
    ),
    saysWhatGoes(
      ({ changes, features_gone }) => ({
        given: changes.featureInstances,
        gone: features_gone,
      }),
      "changes.featureInstances and features_gone"
    ),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...CalendarResource.fields, before: Before }),
});
export const describeUpdateCalendarResource = describeContract(
  updateCalendarResource
);

export const deleteCalendarResource = defineFunction({
  title: "Delete a room or resource",
  ...asks(
    "google-admin::calendar-resources::delete",
    "Removes a room or other bookable resource for good. Google does not say what becomes of its bookings."
  ),
  input: Schema.Struct({ account, ...onResource }).check(
    showsWhole(deleteRoomLine)
  ),
  output: Done,
});
export const describeDeleteCalendarResource = describeContract(
  deleteCalendarResource
);

const BASE = `${CUSTOMER}/resources/calendars`;

const one = (resource: string) => ({
  params: { resource },
  path: `${BASE}/{resource}`,
});

const theResource = (input: {
  readonly account?: string | undefined;
  readonly resource: string;
  readonly resource_name_now: string | null;
}) =>
  asRead(
    "room",
    { account: input.account, ...one(input.resource) },
    CalendarResource,
    ({ resourceId, resourceName }) =>
      resourceId === input.resource &&
      (resourceName ?? null) === input.resource_name_now
  );

const namesOf = (
  instances: (typeof CalendarResource.Type)["featureInstances"]
) => instances?.map(({ feature }) => feature.name);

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
    Effect.gen(function* create() {
      yield* requirePersonApproval(createCalendarResource);
      yield* takesAll(createCalendarResource, input);
      return yield* ask(
        {
          account: input.account,
          body: input.resource,
          method: "POST",
          path: BASE,
        },
        CalendarResource
      );
    })
  ),
  implement(updateCalendarResource, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateCalendarResource);
      yield* takesAll(updateCalendarResource, input);
      const { found, raw } = yield* theResource(input);
      yield* onlyGoes("list of features", {
        added: input.features_new,
        given: namesOf(input.changes.featureInstances),
        gone: input.features_gone,
        now: namesOf(found.featureInstances),
      });
      const updated = yield* ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          ...one(input.resource),
        },
        CalendarResource
      );
      return { ...updated, before: replaced(raw, Object.keys(input.changes)) };
    })
  ),
  implement(deleteCalendarResource, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteCalendarResource);
      yield* takesAll(deleteCalendarResource, input);
      yield* theResource(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...one(input.resource),
      });
    })
  ),
  describing(describeCreateCalendarResource, createRoomLine),
  describing(describeUpdateCalendarResource, updateRoomLine),
  describing(describeDeleteCalendarResource, deleteRoomLine)
);
