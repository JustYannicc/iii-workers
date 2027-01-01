import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// The mailbox as a whole: profile, history, conversations, import and insert, watch.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { leftTo } from "./asks.ts";
import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import { ME } from "./google.ts";
import { labelNamed, labelsOf } from "./labels.ts";
import {
  describeImportMessage,
  describeStartWatch,
  getProfile,
  History,
  importMessage,
  insertMessage,
  listHistory,
  listThreads,
  Profile,
  startWatch,
  stopWatch,
  Watching,
} from "./mailbox-contracts.ts";
import { SPAM } from "./modify.ts";
import { listThreadsByTools } from "./read-by-tools.ts";
import { service } from "./service.ts";
import { importLine, watchLine } from "./setting-lines.ts";
import { settings } from "./settings.ts";
import { describing, takesAll } from "./takes.ts";
import { asIs, thin, thinWrite } from "./thin.ts";
import { messageRequest } from "./upload.ts";

const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/u;

const Placed = Schema.Struct({
  id: Schema.String,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  threadId: Schema.String,
});

interface Placing {
  readonly account?: string | undefined;
  readonly internal_date_source?: "receivedTime" | "dateHeader" | undefined;
  readonly label_ids?: readonly string[] | undefined;
  readonly never_mark_spam?: boolean | undefined;
  readonly process_for_calendar?: boolean | undefined;
  readonly raw: string;
}

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/insert posts to
// the collection itself; import has a path of its own.
const IMPORT = `${ME}/messages/import`;
const INSERT = `${ME}/messages`;

/** A message put into the mailbox by import or insert; `raw` checked here, never logged. */
const place = (path: typeof IMPORT | typeof INSERT, input: Placing) =>
  Effect.gen(function* placed() {
    const log = yield* EvlogLogger;
    const data = input.raw.replaceAll(/\s/gu, "");
    if (!BASE64.test(data)) {
      return yield* new InvalidMessage({ reason: "raw is not base64" });
    }
    const bytes = Buffer.from(data, "base64");
    const raw = bytes.toString("base64url");
    log.set({ gmail: { bytes: raw.length } });
    const { maxMessageMegabytes } = yield* settings.get;
    const most = Math.floor(maxMessageMegabytes * 1_000_000);
    if (bytes.length > most) {
      return yield* new TooLarge({ bytes: bytes.length, most });
    }
    const labels = given({ labelIds: input.label_ids });
    const message = yield* service
      .send(
        messageRequest({
          account: input.account,
          json: (encoded) => ({ ...labels, raw: encoded }),
          metadata: labels,
          method: "POST",
          path,
          query: {
            internalDateSource: input.internal_date_source,
            neverMarkSpam: input.never_mark_spam,
            processForCalendar: input.process_for_calendar,
          },
          raw,
        })
      )
      .pipe(service.as(Placed));
    log.set({ gmail: { message_id: message.id } });
    return {
      id: message.id,
      label_ids: message.labelIds ?? [],
      thread_id: message.threadId,
    };
  });

/** The ids of labels a person read by name; undefined when the call names none. */
const labelled = Effect.fnUntraced(function* labelled(
  account: string | undefined,
  names: readonly string[] | undefined
) {
  if (names === undefined) {
    return;
  }
  const known = yield* labelsOf(account);
  return yield* Effect.all(names.map((name) => labelNamed(known, name)));
});

export const importMessageLive = implement(importMessage, (input) =>
  Effect.gen(function* importing() {
    yield* requirePersonApproval(importMessage);
    yield* takesAll(importMessage, input);
    const { labels, ...message } = input;
    const label_ids = yield* labelled(input.account, labels);
    return yield* place(IMPORT, { ...message, label_ids });
  })
);

export const insertMessageLive = implement(insertMessage, (input) =>
  Effect.gen(function* inserting() {
    yield* takesAll(insertMessage, input);
    yield* leftTo(
      importMessage,
      "spam",
      (input.label_ids ?? []).some((id) => id.toUpperCase() === SPAM)
    );
    return yield* place(INSERT, input);
  })
);

export const startWatchLive = implement(startWatch, (input) =>
  Effect.gen(function* watching() {
    yield* requirePersonApproval(startWatch);
    yield* takesAll(startWatch, input);
    const { account, labelFilterBehavior, labels, topicName } = input;
    const labelIds = yield* labelled(account, labels);
    return yield* service
      .send({
        account,
        body: given({ labelFilterBehavior, labelIds, topicName }),
        method: "POST",
        path: `${ME}/watch`,
      })
      .pipe(service.as(Watching));
  })
);

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/list#response-body
const ThreadPage = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  threads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        historyId: Schema.optionalKey(Schema.String),
        id: Schema.String,
        snippet: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

export const mailboxFunctions = [
  thin(
    getProfile,
    () => ({ method: "GET", path: `${ME}/profile` }),
    Profile,
    asIs
  ),
  thin(
    listHistory,
    (input) => ({
      method: "GET",
      path: `${ME}/history`,
      query: {
        historyTypes: input.historyType,
        labelId: input.labelId,
        maxResults: input.maxResults,
        pageToken: input.pageToken,
        startHistoryId: input.startHistoryId,
      },
    }),
    Schema.Struct({
      history: Schema.optionalKey(Schema.Array(History)),
      historyId: Schema.String,
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    (list) => ({ ...list, history: list.history ?? [] })
  ),
  implement(listThreads, (input) =>
    byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            method: "GET",
            path: `${ME}/threads`,
            query: {
              includeSpamTrash: input.include_spam_trash,
              labelIds: input.label_id,
              maxResults: input.limit ?? 20,
              pageToken: input.page_token,
              q: input.query,
            },
          })
          .pipe(
            service.as(ThreadPage),
            Effect.map((list) => ({
              next_page_token: list.nextPageToken ?? null,
              threads: (list.threads ?? []).map((each) => ({
                history_id: each.historyId ?? null,
                id: each.id,
                snippet: each.snippet ?? "",
              })),
            }))
          ),
      tools: () => listThreadsByTools(input),
    }).pipe(onItsWay(service, input.account))
  ),
  importMessageLive,
  describing(describeImportMessage, importLine),
  insertMessageLive,
  startWatchLive,
  describing(describeStartWatch, watchLine),
  thinWrite(
    stopWatch,
    () => ({ method: "POST", path: `${ME}/stop` }),
    Schema.Unknown,
    () => ({ done: true as const })
  ),
] as const;
