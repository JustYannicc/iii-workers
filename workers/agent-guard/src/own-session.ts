// Reads of a session's files and messages, kept to the session an agent calls from. Each takes a
// session id. Session Manager keeps a session's files and entries under its id, so all but one of
// these read only the session the call names, and naming the calling session is enough.
// session::read-attachment takes the id only as a hint and finds a file by its own id in any
// session, so for it the guard also asks Session Manager whether the file is the calling session's.
// Own means the session the call comes from: a sub-agent reading its parent's file is refused too.
import { Duration, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

/** The reads `ownSessionReads` may name: those whose binding to a session is known here. */
export const OWN_SESSION_READS = [
  "session::get-attachment",
  "session::get-message",
  "session::list-attachments",
  "session::messages",
  "session::messages-range",
  "session::read-attachment",
] as const;

export type OwnSessionRead = (typeof OWN_SESSION_READS)[number];

/** The one read that finds a file by its id in any session, whatever session it names. */
const BY_FILE_ID: OwnSessionRead = "session::read-attachment";

/** A call's arguments as the hook hands them: any JSON, of which the guard reads two fields. */
export type CallArguments = typeof Schema.Json.Type;

/** The two fields of a call's arguments the hook asks the harness for, and nothing else. */
const SessionFields = Schema.Struct({
  session_id: Schema.String,
  attachment_id: Schema.optionalKey(Schema.String),
});
const decodeFields = Schema.decodeUnknownOption(SessionFields);

/** Whose session a call reads, as far as its arguments say without asking anyone. */
export type Scope =
  | { readonly kind: "own" }
  | { readonly kind: "other" }
  | { readonly kind: "file"; readonly session: string; readonly file: string };

/** Whose session a call of `functionId` from `caller` reads. No caller, or no session named, is another's. */
export const scopeOf = (
  functionId: string,
  caller: string | undefined,
  args: CallArguments | undefined
): Scope => {
  const fields = decodeFields(args);
  if (
    caller === undefined ||
    Option.isNone(fields) ||
    fields.value.session_id !== caller
  ) {
    return { kind: "other" };
  }
  if (functionId !== BY_FILE_ID) {
    return { kind: "own" };
  }
  const file = fields.value.attachment_id;
  return file === undefined
    ? { kind: "other" }
    : { file, kind: "file", session: caller };
};

const listAttachments = defineFunction({
  description: "Every attachment's metadata of a session.",
  id: "session::list-attachments",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    attachments: Schema.Array(Schema.Struct({ attachment_id: Schema.String })),
  }),
});

/** Whether `file` is one of `session`'s own attachments, as Session Manager has them now. */
export const holdsFile = (session: string, file: string) =>
  call(
    listAttachments,
    { session_id: session },
    { timeout: Duration.seconds(2) }
  ).pipe(
    Effect.map(({ attachments }) =>
      attachments.some((each) => each.attachment_id === file)
    )
  );

/** What an agent is told when it reads another session's file or messages. */
export const otherSession = (functionId: string) =>
  `${functionId} reads another chat's files or messages, which agents on this engine may not (agent-guard ownSessionReads). Open it in that chat or paste it here.`;

/** What an agent is told when the guard could not ask Session Manager whose file it is. */
export const unchecked = (functionId: string) =>
  `${functionId} is refused: agent-guard could not check with Session Manager that the file is this chat's, and refuses until it can.`;
