// The functions a person approved for the rest of a chat: which count now, in which chat, and what
// a "Take back" on the page names. The gate keeps them in its memory, so its restart ends them all, and
// this worker ends each once it is old (always-end.ts).
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

const Granted = Schema.Struct({
  function_id: Schema.String,
  granted_at: Schema.Int,
  namespace: Schema.optionalKey(Schema.String),
  session_id: Schema.String,
});

export const listAlways = defineFunction({
  description:
    "Lists the functions approved for the rest of a session, as approval-gate holds them.",
  id: "approval::list-approve-always",
  input: Schema.Struct({}),
  output: Schema.Struct({ granted: Schema.Array(Granted) }),
});

export const sessionTitle = defineFunction({
  description: "Reads a session's title.",
  id: "session::get",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({ meta: Schema.Struct({ title: Schema.String }) })
  ),
});

export interface Always extends Schema.Schema.Type<typeof Granted> {
  /** The chat's title; empty when it has none or can't be read. */
  readonly chat: string;
}

/** How long one lasts at most, from when it was given: a chat long forgotten asks again. */
export const ALWAYS_MS = 12 * 60 * 60_000;

const ID_CHARS = 32;

/** Its name in the page's form. */
export const alwaysId = ({
  function_id: functionId,
  namespace = "",
  session_id: session,
}: Pick<Always, "function_id" | "namespace" | "session_id">) =>
  createHash("sha256")
    .update(JSON.stringify([session, namespace, functionId]))
    .digest("hex")
    .slice(0, ID_CHARS);

const TITLE_TIMEOUT = "3 seconds";
const AT_ONCE = 8;

const titleOf = (session: string) =>
  call(sessionTitle, { session_id: session }, { timeout: TITLE_TIMEOUT }).pipe(
    Effect.map((found) => found?.meta.title.trim() ?? ""),
    // The list is worth showing without a name.
    Effect.orElseSucceed(() => "")
  );

export const grantedNow = call(listAlways, {}).pipe(
  Effect.map(({ granted }) => granted)
);

/** What counts now, each with its chat's title. */
export const alwaysNow = grantedNow.pipe(
  Effect.flatMap((granted) =>
    Effect.forEach(
      granted,
      (each) =>
        titleOf(each.session_id).pipe(
          Effect.map((chat): Always => ({ ...each, chat }))
        ),
      { concurrency: AT_ONCE }
    )
  )
);
