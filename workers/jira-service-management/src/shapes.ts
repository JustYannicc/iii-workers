// The shapes of Service Management's answers that more than one handler reads.
import { Schema } from "effect";

// Service Management's pages: values from start, and whether it was the last.
export const pageOfItems = <A>(item: Schema.Codec<A, unknown>) =>
  Schema.Struct({
    isLastPage: Schema.optionalKey(Schema.Boolean),
    start: Schema.optionalKey(Schema.Int),
    values: Schema.Array(item),
  });
export const nextOf = (page: {
  readonly isLastPage?: boolean;
  readonly start?: number;
  readonly values: readonly unknown[];
}) =>
  page.isLastPage === false ? (page.start ?? 0) + page.values.length : null;

export const User = Schema.Struct({
  accountId: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
});
export const personOf = (user: typeof User.Type | undefined) =>
  user === undefined
    ? null
    : { account_id: user.accountId, name: user.displayName ?? user.accountId };
export const When = Schema.optionalKey(
  Schema.Struct({ iso8601: Schema.optionalKey(Schema.String) })
);
