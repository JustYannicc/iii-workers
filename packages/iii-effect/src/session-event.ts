// The wide event of a session: its merged fields and `session.*`, in the session's own trace (the
// one each invocation's event names), linked to the traces of the invocations that touched it.
import { Data, Effect, Tracer } from "effect";

import type { End, Stored } from "./session-record.ts";
import { asUnit } from "./wide-event.ts";

/** Emit `session`'s wide event, ended because of `end` (`closed`, `idle`). */
export const emitSession = (
  name: string,
  workerName: string,
  session: Stored,
  end: End
): Effect.Effect<void> =>
  Effect.void.pipe(
    asUnit(name, {
      ...session.fields,
      iii: { worker: workerName },
      session: {
        ...(session.continues === undefined
          ? {}
          : { continues: session.continues }),
        dropped: session.dropped,
        end,
        id: session.id,
        invocations: session.invocations,
        key: session.key,
        name,
        opened: new Date(session.opened).toISOString(),
        touches: session.touches,
        traces: session.links.map(({ traceId }) => traceId),
      },
    }),
    Effect.withSpan(`session ${name}`, {
      links: session.links.map((span) => ({
        attributes: {},
        span: Tracer.externalSpan({ ...span, sampled: true }),
      })),
    }),
    Effect.withParentSpan(
      Tracer.externalSpan({
        sampled: true,
        spanId: session.span,
        traceId: session.trace,
      })
    ),
    Effect.uninterruptible
  );

class SessionWriteDropped extends Data.TaggedError("SessionWriteDropped")<{
  readonly message: string;
}> {}

/**
 * Touches the store refused for good (or that could never be written) are dropped, and an end
 * that failed (`what` says which) is left to a later sweep: one failed wide event
 * (`action: "iii-effect::session"`) and an error line say so.
 */
export const reportDropped = (
  name: string,
  workerName: string,
  key: string,
  why: string,
  touches: number,
  what?: string
): Effect.Effect<void> =>
  Effect.fail(
    new SessionWriteDropped({
      message: `${name} session ${key}: ${what ?? `${touches === 0 ? "its idle end" : `${touches} touches`} not stored`}: ${why}`,
    })
  ).pipe(
    asUnit("iii-effect::session", {
      iii: { worker: workerName },
      session: { dropped: touches, key, name },
    }),
    // Logged in words on purpose: this package's sentence, the failure in it by its kind.
    Effect.tapError((dropped) => Effect.logError(dropped.message)),
    Effect.ignore
  );
