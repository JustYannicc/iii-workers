import { given } from "connect/service";
// The mailbox as a whole: profile, history, conversations, import and insert, watch.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import { ME } from "./google.ts";
import {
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
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { asIs, thin } from "./thin.ts";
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
const place = (path: typeof IMPORT | typeof INSERT) => (input: Placing) =>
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
  thin(
    listThreads,
    (input) => ({
      method: "GET",
      path: `${ME}/threads`,
      query: {
        includeSpamTrash: input.include_spam_trash,
        labelIds: input.label_id,
        maxResults: input.limit ?? 20,
        pageToken: input.page_token,
        q: input.query,
      },
    }),
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/list#response-body
    Schema.Struct({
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
    }),
    (list) => ({
      next_page_token: list.nextPageToken ?? null,
      threads: (list.threads ?? []).map((each) => ({
        history_id: each.historyId ?? null,
        id: each.id,
        snippet: each.snippet ?? "",
      })),
    })
  ),
  implement(importMessage, place(IMPORT)),
  implement(insertMessage, place(INSERT)),
  thin(
    startWatch,
    ({ account: _, ...body }) => ({
      body,
      method: "POST",
      path: `${ME}/watch`,
    }),
    Watching,
    asIs
  ),
  thin(
    stopWatch,
    () => ({ method: "POST", path: `${ME}/stop` }),
    Schema.Unknown,
    () => ({ done: true as const })
  ),
] as const;
