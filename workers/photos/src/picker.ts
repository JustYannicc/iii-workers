// The handlers: one request each through connect, decoded with what the Picker answers and shaped
// into the function's output. The wide event gets the session id and a count, never file names.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  createSession,
  deleteSession,
  getSession,
  listMedia,
} from "./contracts.ts";
import { service } from "./service.ts";

const Text = Schema.optionalKey(Schema.String);

// https://developers.google.com/photos/picker/reference/rest/v1/sessions
const PickingSession = Schema.Struct({
  expireTime: Text,
  id: Schema.String,
  mediaItemsSet: Schema.optionalKey(Schema.Boolean),
  pickerUri: Schema.String,
  pollingConfig: Schema.optionalKey(
    Schema.Struct({ pollInterval: Text, timeoutIn: Text })
  ),
});

// https://developers.google.com/photos/picker/reference/rest/v1/mediaItems
const PickedMediaItem = Schema.Struct({
  createTime: Text,
  id: Schema.String,
  mediaFile: Schema.optionalKey(
    Schema.Struct({
      baseUrl: Text,
      filename: Text,
      mediaFileMetadata: Schema.optionalKey(
        Schema.Struct({
          height: Schema.optionalKey(Schema.Int),
          width: Schema.optionalKey(Schema.Int),
        })
      ),
      mimeType: Text,
    })
  ),
  type: Schema.String,
});
const MediaPage = Schema.Struct({
  mediaItems: Schema.optionalKey(Schema.Array(PickedMediaItem)),
  nextPageToken: Text,
});

/** A protobuf Duration as Google writes it in JSON, such as "5s" or "1.5s", in seconds. */
export const secondsOf = (duration: string | undefined): number | null => {
  const match = /^(?<seconds>\d+(?:\.\d+)?)s$/u.exec(duration ?? "");
  return match?.groups?.seconds === undefined
    ? null
    : Number(match.groups.seconds);
};

const sessionOf = (session: typeof PickingSession.Type) => ({
  expires_at: session.expireTime ?? null,
  id: session.id,
  picked: session.mediaItemsSet ?? false,
  picker_link: session.pickerUri,
  poll_every_seconds: secondsOf(session.pollingConfig?.pollInterval),
  stop_polling_after_seconds: secondsOf(session.pollingConfig?.timeoutIn),
});

const note = (fields: Readonly<Record<string, string | number | boolean>>) =>
  Effect.gen(function* noted() {
    const log = yield* EvlogLogger;
    log.set({ photos: fields });
  });

const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;

export const createSessionLive = implement(
  createSession,
  ({ account, max_items }) =>
    service
      .send({
        account,
        // Google's int64 is a string in JSON.
        body:
          max_items === undefined
            ? {}
            : { pickingConfig: { maxItemCount: String(max_items) } },
        method: "POST",
        path: "/v1/sessions",
      })
      .pipe(
        service.as(PickingSession),
        Effect.map(sessionOf),
        Effect.tap((session) => note({ session: session.id }))
      )
);

export const getSessionLive = implement(getSession, ({ account, id }) =>
  note({ session: id }).pipe(
    Effect.andThen(
      service.send({ account, method: "GET", path: sessionPath(id) })
    ),
    service.as(PickingSession),
    Effect.map(sessionOf),
    Effect.tap((session) => note({ picked: session.picked }))
  )
);

export const deleteSessionLive = implement(deleteSession, ({ account, id }) =>
  note({ session: id }).pipe(
    Effect.andThen(
      service.send({ account, method: "DELETE", path: sessionPath(id) })
    ),
    Effect.as({ id })
  )
);

export const listMediaLive = implement(listMedia, (input) =>
  note({ session: input.session_id }).pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "GET",
        path: "/v1/mediaItems",
        query: {
          pageSize: input.limit,
          pageToken: input.page_token,
          sessionId: input.session_id,
        },
      })
    ),
    service.as(MediaPage),
    Effect.map((page) => ({
      items: (page.mediaItems ?? []).map((item) => ({
        base_url: item.mediaFile?.baseUrl ?? null,
        created_at: item.createTime ?? null,
        filename: item.mediaFile?.filename ?? null,
        height: item.mediaFile?.mediaFileMetadata?.height ?? null,
        id: item.id,
        mime_type: item.mediaFile?.mimeType ?? null,
        type: item.type,
        width: item.mediaFile?.mediaFileMetadata?.width ?? null,
      })),
      next_page_token: page.nextPageToken ?? null,
    })),
    Effect.tap(({ items }) => note({ count: items.length }))
  )
);
