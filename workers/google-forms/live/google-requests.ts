/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The request bodies the fake knows, as Google documents them. The fake decodes each strictly, so
// a field Google does not have is refused, as Google refuses it.
import { Schema } from "effect";

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create#request-body
export const CreateBody = Schema.Struct({
  info: Schema.Struct({
    documentTitle: Schema.optionalKey(Schema.String),
    title: Schema.String,
  }),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings#request-body
export const SetPublishSettings = Schema.Struct({
  publishSettings: Schema.Struct({
    publishState: Schema.Struct({
      isAcceptingResponses: Schema.Boolean,
      isPublished: Schema.Boolean,
    }),
  }),
  updateMask: Schema.optionalKey(Schema.Literals(["publishState", "*"])),
});

const Location = Schema.Struct({ index: Schema.Int });
const optional = Schema.optionalKey;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Question
const Question = Schema.Struct({
  choiceQuestion: optional(
    Schema.Struct({
      options: Schema.Array(
        Schema.Struct({
          goToAction: optional(Schema.String),
          goToSectionId: optional(Schema.String),
          isOther: optional(Schema.Boolean),
          value: optional(Schema.String),
        })
      ),
      shuffle: optional(Schema.Boolean),
      type: Schema.Literals(["RADIO", "CHECKBOX", "DROP_DOWN"]),
    })
  ),
  dateQuestion: optional(
    Schema.Struct({
      includeTime: optional(Schema.Boolean),
      includeYear: optional(Schema.Boolean),
    })
  ),
  grading: optional(Schema.Record(Schema.String, Schema.Unknown)),
  questionId: optional(Schema.String),
  ratingQuestion: optional(
    Schema.Struct({
      iconType: Schema.Literals(["STAR", "HEART", "THUMB_UP"]),
      ratingScaleLevel: Schema.Int,
    })
  ),
  required: optional(Schema.Boolean),
  scaleQuestion: optional(
    Schema.Struct({
      high: Schema.Int,
      highLabel: optional(Schema.String),
      low: Schema.Int,
      lowLabel: optional(Schema.String),
    })
  ),
  textQuestion: optional(
    Schema.Struct({ paragraph: optional(Schema.Boolean) })
  ),
  timeQuestion: optional(Schema.Struct({ duration: optional(Schema.Boolean) })),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Item
const Item = Schema.Struct({
  description: optional(Schema.String),
  imageItem: optional(Schema.Unknown),
  itemId: optional(Schema.String),
  pageBreakItem: optional(Schema.Unknown),
  questionGroupItem: optional(Schema.Unknown),
  questionItem: optional(
    Schema.Struct({ image: optional(Schema.Unknown), question: Question })
  ),
  textItem: optional(Schema.Unknown),
  title: optional(Schema.String),
  videoItem: optional(Schema.Unknown),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request
export const Request = Schema.Union([
  Schema.Struct({
    updateFormInfo: Schema.Struct({
      info: Schema.Struct({
        description: Schema.optionalKey(Schema.String),
        title: Schema.optionalKey(Schema.String),
      }),
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    updateSettings: Schema.Struct({
      // https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#FormSettings
      settings: Schema.Struct({
        emailCollectionType: optional(
          Schema.Literals(["DO_NOT_COLLECT", "VERIFIED", "RESPONDER_INPUT"])
        ),
        quizSettings: optional(Schema.Struct({ isQuiz: Schema.Boolean })),
      }),
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    createItem: Schema.Struct({ item: Item, location: Location }),
  }),
  Schema.Struct({
    updateItem: Schema.Struct({
      item: Item,
      location: Location,
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    moveItem: Schema.Struct({
      newLocation: Location,
      originalLocation: Location,
    }),
  }),
  Schema.Struct({ deleteItem: Schema.Struct({ location: Location }) }),
]);
export type Request = typeof Request.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request-body
export const BatchBody = Schema.Struct({
  includeFormInResponse: Schema.optionalKey(Schema.Boolean),
  requests: Schema.Array(Schema.Unknown),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.String })
  ),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/create#request-body
export const CreateWatch = Schema.Struct({
  watch: Schema.Struct({
    eventType: Schema.Literals(["SCHEMA", "RESPONSES"]),
    target: Schema.Struct({
      topic: Schema.Struct({ topicName: Schema.String }),
    }),
  }),
  watchId: Schema.optionalKey(Schema.String),
});
