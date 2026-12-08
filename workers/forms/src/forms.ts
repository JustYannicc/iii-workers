// The handlers: one request each through connect, decoded with the parts of Google's answer this
// worker reads, and shaped into the function's output.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";

import { getForm, KINDS, setPublishSettings } from "./contracts.ts";
import { service } from "./service.ts";

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#PublishState
const PublishState = Schema.Struct({
  isAcceptingResponses: Schema.optionalKey(Schema.Boolean),
  isPublished: Schema.optionalKey(Schema.Boolean),
});
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#PublishSettings
const PublishSettings = Schema.Struct({
  publishState: Schema.optionalKey(PublishState),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Item
const GoogleItem = Schema.Struct({
  imageItem: Schema.optionalKey(Schema.Unknown),
  itemId: Schema.optionalKey(Schema.String),
  pageBreakItem: Schema.optionalKey(Schema.Unknown),
  questionGroupItem: Schema.optionalKey(Schema.Unknown),
  questionItem: Schema.optionalKey(Schema.Unknown),
  textItem: Schema.optionalKey(Schema.Unknown),
  title: Schema.optionalKey(Schema.String),
  videoItem: Schema.optionalKey(Schema.Unknown),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Form
const GoogleForm = Schema.Struct({
  formId: Schema.String,
  info: Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    documentTitle: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
  }),
  items: Schema.optionalKey(Schema.Array(GoogleItem)),
  linkedSheetId: Schema.optionalKey(Schema.String),
  publishSettings: Schema.optionalKey(PublishSettings),
  responderUri: Schema.optionalKey(Schema.String),
  revisionId: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings#response-body
const SetPublishSettingsAnswer = Schema.Struct({
  formId: Schema.String,
  publishSettings: Schema.optionalKey(PublishSettings),
});

const kindOf = (item: typeof GoogleItem.Type) =>
  KINDS.find(([field]) => item[field] !== undefined)?.[1] ?? "other";

// A form made before publishing existed (a legacy form) has no publishSettings. A form that has
// them but no publishState is a new form that was never published.
const stateOf = (settings: typeof PublishSettings.Type | undefined) =>
  settings === undefined
    ? null
    : {
        accepting_responses:
          settings.publishState?.isAcceptingResponses ?? false,
        published: settings.publishState?.isPublished ?? false,
      };

const path = (id: string) => `/v1/forms/${encodeURIComponent(id)}`;

export const getFormLive = implement(getForm, ({ account, id }) =>
  Effect.gen(function* getFormHandler() {
    const log = yield* EvlogLogger;
    const form = yield* service
      .send({ account, method: "GET", path: path(id) })
      .pipe(service.as(GoogleForm));
    const items = form.items ?? [];
    log.set({ forms: { form: form.formId, items: items.length } });
    return {
      description: form.info.description ?? null,
      document_title: form.info.documentTitle ?? null,
      edit_link: `https://docs.google.com/forms/d/${encodeURIComponent(form.formId)}/edit`,
      id: form.formId,
      items: items.map((item) => ({
        id: item.itemId ?? null,
        kind: kindOf(item),
        title: item.title ?? null,
      })),
      linked_sheet_id: form.linkedSheetId ?? null,
      publish_state: stateOf(form.publishSettings),
      responder_link: form.responderUri ?? null,
      revision_id: form.revisionId ?? null,
      title: form.info.title ?? "",
    };
  })
);

export const setPublishSettingsLive = implement(
  setPublishSettings,
  ({ account, accepting_responses, id, published }) =>
    Effect.gen(function* setPublishSettingsHandler() {
      const log = yield* EvlogLogger;
      // Google wants both, and refuses accepting answers while unpublished.
      const accepting = published && (accepting_responses ?? true);
      log.set({ forms: { accepting, form: id, published } });
      const answer = yield* service
        .send({
          account,
          body: {
            publishSettings: {
              publishState: {
                isAcceptingResponses: accepting,
                isPublished: published,
              },
            },
            updateMask: "publishState",
          },
          method: "POST",
          path: `${path(id)}:setPublishSettings`,
        })
        .pipe(service.as(SetPublishSettingsAnswer));
      const state = stateOf(answer.publishSettings) ?? {
        accepting_responses: false,
        published: false,
      };
      return { id: answer.formId, ...state };
    })
);

/** Every function the worker serves, for the worker and its tests. */
export const functions = serve(getFormLive, setPublishSettingsLive);
