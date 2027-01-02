// The chat is the one whose agent makes this call, by the harness's own connection.
import { createHash } from "node:crypto";

import { Config, Effect, Option, Schema } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { InvalidMessage } from "./compose-contracts.ts";

const workerInfo = defineFunction({
  description: "One connection and the functions registered on it.",
  id: "engine::workers::info",
  input: Schema.Struct({ name: Schema.String, namespace: Schema.String }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
    worker: Schema.Struct({ id: Schema.String, namespace: Schema.String }),
  }),
});

const stamp = Schema.decodeUnknownOption(
  Schema.Struct({ __harness_session: Schema.NonEmptyString })
);
const outside = () =>
  new InvalidMessage({
    reason:
      "Only this chat can attach its files by id, so give the file as data.",
  });

export const callersChat = Effect.fnUntraced(function* chat(
  connection: string | undefined
) {
  const invocation = yield* CurrentInvocation;
  const session = Option.getOrUndefined(
    stamp(invocation?.metadata)
  )?.__harness_session;
  if (connection === undefined || session === undefined) {
    return yield* outside();
  }
  const namespace = yield* Config.String("III_NAMESPACE").pipe(
    Config.withDefault(""),
    Effect.map((name) => name.trim() || "default"),
    Effect.mapError(outside)
  );
  const { worker, functions } = yield* call(workerInfo, {
    name: "harness",
    namespace,
  }).pipe(Effect.mapError(outside));
  if (
    connection !== worker.id ||
    worker.namespace !== namespace ||
    !functions.some((fn) => fn.function_id === "harness::send")
  ) {
    return yield* outside();
  }
  return session;
});

const getAttachment = defineFunction({
  description: "A file attached to one chat, with its bytes when asked for.",
  id: "session::get-attachment",
  input: Schema.Struct({
    attachment_id: Schema.String,
    include_data: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Schema.NullOr(
    Schema.Struct({
      attachment: Schema.Struct({
        attachment_id: Schema.String,
        mime: Schema.String,
        name: Schema.String,
        session_id: Schema.String,
        sha256: Schema.String,
        size: Schema.Int,
      }),
      data: Schema.NullOr(Schema.String),
    })
  ),
});

// session-manager's limit on a whole file in one engine message.
const WHOLE = 47 * 1024 * 1024;
const unavailable = () =>
  new InvalidMessage({
    reason:
      "This chat has no readable attachment matching that id and SHA-256.",
  });

interface Reference {
  readonly attachment_id: string;
  readonly sha256: string;
}

/** Ask for the size before fetching a whole file. Check both answers against the same chat and id. */
export const chatFile = Effect.fnUntraced(function* chatFile(
  session: string,
  reference: Reference
) {
  const { attachment_id, sha256 } = reference;
  const read = (include_data: boolean) =>
    call(getAttachment, {
      attachment_id,
      include_data,
      session_id: session,
    }).pipe(
      Effect.mapError(unavailable),
      Effect.filterOrFail((answer) => answer !== null, unavailable),
      Effect.filterOrFail(
        ({ attachment }) =>
          attachment.session_id === session &&
          attachment.attachment_id === attachment_id &&
          attachment.sha256 === sha256 &&
          attachment.size >= 0 &&
          attachment.size <= WHOLE,
        unavailable
      )
    );
  const { attachment } = yield* read(false);
  const { name, mime, size } = attachment;
  return {
    filename: name,
    mime_type: mime,
    size,
    bytes: Effect.gen(function* checkedBytes() {
      const { attachment: now, data } = yield* read(true);
      if (
        data === null ||
        now.name !== name ||
        now.mime !== mime ||
        now.size !== size
      ) {
        return yield* unavailable();
      }
      const bytes = Buffer.from(data, "base64");
      if (
        bytes.length !== size ||
        createHash("sha256").update(bytes).digest("hex") !== sha256
      ) {
        return yield* unavailable();
      }
      return bytes;
    }),
  };
});
