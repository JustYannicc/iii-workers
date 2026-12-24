import { given } from "connect/service";
// The handlers for watches: Google tells a Cloud Pub/Sub topic when a form or its answers change.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { formPath } from "./api.ts";
import {
  createWatch,
  deleteWatch,
  listWatches,
  renewWatch,
} from "./contracts.ts";
import { GoogleWatch, WatchList } from "./google.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";

const EVENTS = { RESPONSES: "responses", SCHEMA: "schema" } as const;

const isEvent = (value: string | undefined): value is keyof typeof EVENTS =>
  value === "RESPONSES" || value === "SCHEMA";

const watchOf = (watch: GoogleWatch) => ({
  created_at: watch.createTime ?? null,
  error:
    watch.errorType === undefined ||
    watch.errorType === "ERROR_TYPE_UNSPECIFIED"
      ? null
      : watch.errorType,
  event_type: isEvent(watch.eventType) ? EVENTS[watch.eventType] : null,
  expires_at: watch.expireTime ?? null,
  id: watch.id,
  state: watch.state ?? null,
  topic: watch.target?.topic?.topicName ?? null,
});

const watchesPath = (form: string) => ({
  params: formPath(form).params,
  path: `${formPath(form).path}/watches`,
});
const watchPath = (form: string, watch: string) => ({
  params: { ...watchesPath(form).params, watch },
  path: `${watchesPath(form).path}/{watch}`,
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/create
export const createWatchLive = implement(createWatch, (input) =>
  Effect.gen(function* createWatchHandler() {
    yield* takesAll(createWatch, input);
    const log = yield* EvlogLogger;
    const watch = yield* service
      .send({
        account: input.account,
        body: given({
          watch: {
            eventType: input.event_type === "schema" ? "SCHEMA" : "RESPONSES",
            target: { topic: { topicName: input.topic } },
          },
          watchId: input.watch_id,
        }),
        method: "POST",
        ...watchesPath(input.form_id),
      })
      .pipe(service.as(GoogleWatch));
    log.set({ "google-forms": { form: input.form_id, watch: watch.id } });
    return watchOf(watch);
  })
);

export const listWatchesLive = implement(listWatches, ({ account, form_id }) =>
  Effect.gen(function* listWatchesHandler() {
    const log = yield* EvlogLogger;
    const list = yield* service
      .send({ account, method: "GET", ...watchesPath(form_id) })
      .pipe(service.as(WatchList));
    const watches = list.watches ?? [];
    log.set({ "google-forms": { form: form_id, watches: watches.length } });
    return { watches: watches.map(watchOf) };
  })
);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/renew
export const renewWatchLive = implement(renewWatch, (input) =>
  Effect.gen(function* renewWatchHandler() {
    yield* takesAll(renewWatch, input);
    const { account, form_id, watch_id } = input;
    const log = yield* EvlogLogger;
    log.set({ "google-forms": { form: form_id, watch: watch_id } });
    const watch = yield* service
      .send({
        account,
        method: "POST",
        params: watchPath(form_id, watch_id).params,
        path: `${watchPath(form_id, watch_id).path}:renew`,
      })
      .pipe(service.as(GoogleWatch));
    return watchOf(watch);
  })
);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/delete
export const deleteWatchLive = implement(deleteWatch, (input) =>
  Effect.gen(function* deleteWatchHandler() {
    yield* takesAll(deleteWatch, input);
    const { account, form_id, watch_id } = input;
    const log = yield* EvlogLogger;
    log.set({ "google-forms": { form: form_id, watch: watch_id } });
    yield* service.send({
      account,
      method: "DELETE",
      ...watchPath(form_id, watch_id),
    });
    return { deleted: true };
  })
);
