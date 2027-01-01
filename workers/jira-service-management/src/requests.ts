import { readable } from "atlassian";
import { given } from "connect/service";
// Customer requests: list, read, raise, and move along by a transition. Summaries and
// descriptions never go on the wide event; keys, ids, counts and the site do. None of these is
// experimental.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  createRequest,
  createRequestAsked,
  transitionRequest,
  transitionRequestAsked,
} from "./contracts/asked.ts";
import {
  getRequest,
  listRequests,
  listTransitions,
} from "./contracts/requests.ts";
import type { CustomerRequest } from "./contracts/requests.ts";
import { service } from "./service.ts";
import { nextOf, pageOfItems, personOf, User, When } from "./shapes.ts";
import { below, LOG, pageOf, siteOf } from "./site.ts";

const RawRequest = Schema.Struct({
  _links: Schema.optionalKey(
    Schema.Struct({ web: Schema.optionalKey(Schema.String) })
  ),
  createdDate: When,
  currentStatus: Schema.optionalKey(
    Schema.Struct({
      status: Schema.optionalKey(Schema.String),
      statusCategory: Schema.optionalKey(Schema.String),
    })
  ),
  issueId: Schema.String,
  issueKey: Schema.String,
  reporter: Schema.optionalKey(User),
  requestFieldValues: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fieldId: Schema.String,
        label: Schema.optionalKey(Schema.String),
        value: Schema.optionalKey(Schema.Unknown),
      })
    )
  ),
  requestTypeId: Schema.String,
  serviceDeskId: Schema.String,
});

// A field's value as text: strings as they are, anything structured as JSON.
const valueText = (value: unknown) => {
  if (value === undefined || value === null) {
    return "";
  }
  return typeof value === "string" ? value : JSON.stringify(value);
};

const requestOf = (raw: typeof RawRequest.Type): CustomerRequest => ({
  created: raw.createdDate?.iso8601 ?? null,
  fields: (raw.requestFieldValues ?? []).map((field) => ({
    id: field.fieldId,
    label: field.label ?? field.fieldId,
    value: valueText(field.value),
  })),
  id: raw.issueId,
  key: raw.issueKey,
  reporter: personOf(raw.reporter),
  request_type_id: raw.requestTypeId,
  service_desk_id: raw.serviceDeskId,
  status: raw.currentStatus?.status ?? null,
  status_category: raw.currentStatus?.statusCategory ?? null,
  url: raw._links?.web ?? null,
});

export const listRequestsLive = implement(listRequests, (input) =>
  Effect.gen(function* listRequestsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const page = yield* at
      .send({
        method: "GET",
        path: `${at.api}/request`,
        query: {
          limit: yield* pageOf(input.limit),
          approvalStatus: input.approval_status,
          requestOwnership: input.ownership,
          requestStatus: input.status,
          searchTerm: input.query,
          serviceDeskId: input.service_desk_id,
          start: input.start,
        },
      })
      .pipe(service.as(pageOfItems(RawRequest)));
    log.set({ [LOG]: { requests: page.values.length } });
    return { next_start: nextOf(page), requests: page.values.map(requestOf) };
  })
);

export const getRequestLive = implement(getRequest, (input) =>
  Effect.gen(function* getRequestHandler() {
    const at = yield* siteOf(input, { request: input.key });
    const raw = yield* at
      .send({ method: "GET", ...at.request(input.key) })
      .pipe(service.as(RawRequest));
    return requestOf(raw);
  })
);

export const createRequestLive = implement(createRequest, (input) =>
  Effect.gen(function* createRequestHandler() {
    yield* requirePersonApproval(createRequest);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, {
      request_type: input.request_type_id,
      service_desk: input.service_desk_id,
    });
    yield* createRequestAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: given({
          raiseOnBehalfOf: input.on_behalf_of,
          requestFieldValues: {
            ...input.fields,
            ...given({
              description: input.description,
              summary: input.summary,
            }),
          },
          requestTypeId: input.request_type_id,
          serviceDeskId: input.service_desk_id,
        }),
        method: "POST",
        path: `${at.api}/request`,
      })
      .pipe(service.as(RawRequest));
    log.set({ [LOG]: { request: created.issueKey } });
    return requestOf(created);
  })
);

export const listTransitionsLive = implement(listTransitions, (input) =>
  Effect.gen(function* listTransitionsHandler() {
    const at = yield* siteOf(input, { request: input.key });
    const page = yield* at
      .send({
        method: "GET",
        ...below(at.request(input.key), "/transition"),
        query: { limit: yield* pageOf(input.limit), start: input.start },
      })
      .pipe(
        service.as(
          pageOfItems(Schema.Struct({ id: Schema.String, name: Schema.String }))
        )
      );
    return { next_start: nextOf(page), transitions: page.values };
  })
);

export const transitionRequestLive = implement(transitionRequest, (input) =>
  Effect.gen(function* transitionRequestHandler() {
    yield* requirePersonApproval(transitionRequest);
    const at = yield* siteOf(input, {
      request: input.key,
      transition: input.transition_id,
    });
    yield* transitionRequestAsked.heldTo(input, at);
    const { currentStatus } = yield* at
      .send({ method: "GET", ...at.request(input.key) })
      .pipe(service.as(RawRequest), readable);
    yield* at.send({
      body: given({
        additionalComment:
          input.comment === undefined ? undefined : { body: input.comment },
        id: input.transition_id,
      }),
      method: "POST",
      ...below(at.request(input.key), "/transition"),
    });
    return {
      before: { status: currentStatus?.status ?? null },
      key: input.key,
    };
  })
);
