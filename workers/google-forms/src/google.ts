/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of Google Forms' answers this worker reads; everything else is dropped on decoding.
// Google leaves out a field whose value is empty, so most fields are optional.
import { Schema } from "effect";

import { ASKED } from "./contracts/requests.ts";

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#PublishSettings
export const PublishSettings = Schema.Struct({
  publishState: Schema.optionalKey(
    Schema.Struct({
      isAcceptingResponses: Schema.optionalKey(Schema.Boolean),
      isPublished: Schema.optionalKey(Schema.Boolean),
    })
  ),
});
export type PublishSettings = typeof PublishSettings.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Item
const Question = Schema.Struct({
  ...Object.fromEntries(
    ASKED.map((each) => [each, Schema.optionalKey(Schema.Unknown)])
  ),
  questionId: Schema.optionalKey(Schema.String),
});
export const GoogleItem = Schema.Struct({
  imageItem: Schema.optionalKey(Schema.Unknown),
  itemId: Schema.optionalKey(Schema.String),
  pageBreakItem: Schema.optionalKey(Schema.Unknown),
  questionGroupItem: Schema.optionalKey(
    Schema.Struct({ questions: Schema.optionalKey(Schema.Array(Question)) })
  ),
  questionItem: Schema.optionalKey(
    Schema.Struct({ question: Schema.optionalKey(Question) })
  ),
  textItem: Schema.optionalKey(Schema.Unknown),
  title: Schema.optionalKey(Schema.String),
  videoItem: Schema.optionalKey(Schema.Unknown),
});
export type GoogleItem = typeof GoogleItem.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Form
export const GoogleForm = Schema.Struct({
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
  // https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#FormSettings
  settings: Schema.optionalKey(
    Schema.Struct({
      emailCollectionType: Schema.optionalKey(Schema.String),
      quizSettings: Schema.optionalKey(
        Schema.Struct({ isQuiz: Schema.optionalKey(Schema.Boolean) })
      ),
    })
  ),
});
export type GoogleForm = typeof GoogleForm.Type;

/** An item as Google has it, every field of it. */
export const ItemNow = Schema.Record(Schema.String, Schema.Json);
export type ItemNow = typeof ItemNow.Type;

/** The same form with its items whole, for a change that hands back what it replaces. */
export const FormNow = Schema.Struct({
  ...GoogleForm.fields,
  items: Schema.optionalKey(Schema.Array(ItemNow)),
});
export type FormNow = typeof FormNow.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings#response-body
export const SetPublishSettingsAnswer = Schema.Struct({
  formId: Schema.String,
  // An answer without them does not say what became of the form, so it is none.
  publishSettings: PublishSettings,
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#response-body
export const BatchUpdateAnswer = Schema.Struct({
  form: Schema.optionalKey(GoogleForm),
  replies: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.Json))
  ),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.optionalKey(Schema.String) })
  ),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses#Answer
const GoogleAnswer = Schema.Struct({
  fileUploadAnswers: Schema.optionalKey(
    Schema.Struct({
      answers: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            fileId: Schema.String,
            fileName: Schema.optionalKey(Schema.String),
            mimeType: Schema.optionalKey(Schema.String),
          })
        )
      ),
    })
  ),
  grade: Schema.optionalKey(
    Schema.Struct({
      correct: Schema.optionalKey(Schema.Boolean),
      score: Schema.optionalKey(Schema.Finite),
    })
  ),
  questionId: Schema.optionalKey(Schema.String),
  textAnswers: Schema.optionalKey(
    Schema.Struct({
      answers: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ value: Schema.optionalKey(Schema.String) })
        )
      ),
    })
  ),
});
export type GoogleAnswer = typeof GoogleAnswer.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses#FormResponse
export const GoogleResponse = Schema.Struct({
  answers: Schema.optionalKey(Schema.Record(Schema.String, GoogleAnswer)),
  createTime: Schema.String,
  lastSubmittedTime: Schema.String,
  respondentEmail: Schema.optionalKey(Schema.String),
  responseId: Schema.String,
  totalScore: Schema.optionalKey(Schema.Finite),
});
export type GoogleResponse = typeof GoogleResponse.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses/list#response-body
export const ResponseList = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  responses: Schema.optionalKey(Schema.Array(GoogleResponse)),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches#Watch
export const GoogleWatch = Schema.Struct({
  createTime: Schema.optionalKey(Schema.String),
  errorType: Schema.optionalKey(Schema.String),
  eventType: Schema.optionalKey(Schema.String),
  expireTime: Schema.optionalKey(Schema.String),
  id: Schema.String,
  state: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(
    Schema.Struct({
      topic: Schema.optionalKey(
        Schema.Struct({ topicName: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
});
export type GoogleWatch = typeof GoogleWatch.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/list#response-body
export const WatchList = Schema.Struct({
  watches: Schema.optionalKey(Schema.Array(GoogleWatch)),
});
