// Who sees a comment, and keeping that while its text changes. Jira's update takes the comment's
// restriction with the text, so the worker reads both first and sends the restriction back as it
// was; and the call names it, so that whoever approves the call reads who sees the comment.
import {
  AnswerTooLarge,
  given,
  ServiceRefused,
  ServiceUnavailable,
  UnexpectedAnswer,
} from "connect/service";
import { Effect, Option, Schema } from "effect";

import { CommentNotChanged } from "./contracts/shared.ts";

/** What Jira says about who sees a comment, both parts absent from one nobody restricted. */
export const visibilityFields = {
  // False on an internal note of Jira Service Management, which customers do not see.
  jsdPublic: Schema.optionalKey(Schema.Unknown),
  visibility: Schema.optionalKey(Schema.Unknown),
};
interface Seen {
  readonly jsdPublic?: unknown;
  readonly visibility?: unknown;
}

// The mark of an internal note, as Jira Service Management keeps it.
const INTERNAL = { key: "sd.public.comment", value: { internal: true } };

const Name = Schema.optionalKey(Schema.NullOr(Schema.String));
const readRestriction = Schema.decodeUnknownOption(
  Schema.Struct({
    identifier: Name,
    type: Schema.Literals(["group", "role"]),
    value: Name,
  })
);

const saysIfInternal = Schema.is(Schema.NullishOr(Schema.Boolean));

const isRestricted = ({ visibility }: Seen) =>
  visibility !== undefined && visibility !== null;

/** The role or group a restricted comment is for, such as role Administrators; none when Jira's answer does not name it. */
const namedIn = ({ visibility }: Seen) =>
  readRestriction(visibility).pipe(
    Option.flatMap(({ identifier, type, value }) => {
      const name = [value, identifier].find((each) => (each ?? "") !== "");
      return name === undefined || name === null
        ? Option.none()
        : Option.some(`${type} ${name}`);
    })
  );

/** The part of a comment the look before a write needs. */
export const WhoSees = Schema.Struct({
  id: Schema.String,
  ...visibilityFields,
});

/** `visible_to` as an answer carries it: only where the comment is restricted. */
export const visibleTo = (comment: Seen): { readonly visible_to?: string } =>
  isRestricted(comment)
    ? {
        visible_to: Option.getOrElse(
          namedIn(comment),
          () => "a role or group that Jira's answer does not name"
        ),
      }
    : {};

/** A failure of the look before the write, saying that nothing was written. */
const unread = <E>(failure: E) => {
  const said = "The comment could not be read first, so it was not changed.";
  if (failure instanceof ServiceRefused) {
    return new ServiceRefused({
      ...given({ code: failure.code, retry_after: failure.retry_after }),
      reason: `${said} ${failure.reason}`,
      service: failure.service,
      status: failure.status,
    });
  }
  if (failure instanceof ServiceUnavailable) {
    return new ServiceUnavailable({
      reason: `${said} ${failure.reason}`,
      service: failure.service,
    });
  }
  // These two say that the request may have taken effect, which a read does not.
  return failure instanceof UnexpectedAnswer ||
    failure instanceof AnswerTooLarge
    ? new CommentNotChanged({ reason: said })
    : failure;
};

/**
 * What the update sends beside the text so that the same people see the comment afterwards. Fails
 * when the comment can't be read, or when `named`, the call's `visible_to`, is not who sees it.
 */
export const sameReaders = <E, R>(
  read: Effect.Effect<Seen, E, R>,
  named: string | undefined
) =>
  Effect.gen(function* readFirst() {
    const comment = yield* read.pipe(Effect.mapError(unread));
    if (!saysIfInternal(comment.jsdPublic)) {
      return yield* new CommentNotChanged({
        reason:
          "Jira's answer does not say whether the comment is an internal note, so it was not changed.",
      });
    }
    if (isRestricted(comment)) {
      const now = Option.getOrUndefined(namedIn(comment));
      if (now === undefined) {
        return yield* new CommentNotChanged({
          reason:
            "Only a role or group can see the comment, and Jira's answer does not say which, so it was not changed.",
        });
      }
      if (named !== now) {
        return yield* new CommentNotChanged({
          reason: `Only the ${now} can see the comment, and the call ${named === undefined ? "does not say so" : `says ${named}`}, so it was not changed. To change its text, call again with visible_to: ${JSON.stringify(now)}; it then stays visible only to them.`,
          visible_to: now,
        });
      }
    } else if (named !== undefined) {
      return yield* new CommentNotChanged({
        reason: `The comment is not restricted to a role or group, and the call says ${named}, so it was not changed. This function does not change who sees a comment: leave visible_to out.`,
      });
    }
    return given({
      properties: comment.jsdPublic === false ? [INTERNAL] : undefined,
      visibility: isRestricted(comment) ? comment.visibility : undefined,
    });
  });
