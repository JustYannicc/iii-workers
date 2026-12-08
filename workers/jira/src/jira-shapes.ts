// Shapes of Jira's answers that more than one handler reads.
import { Schema } from "effect";

/** A person as Jira gives one: an account id and, unless hidden, a display name. */
export const User = Schema.Struct({
  accountId: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
});

/** A person as the worker answers one. */
export const nameOf = (user: typeof User.Type) => ({
  account_id: user.accountId,
  name: user.displayName ?? user.accountId,
});

/** A person as the worker answers one; null for nobody. */
export const personOf = (user: typeof User.Type | null | undefined) =>
  user === undefined || user === null ? null : nameOf(user);

/** Whether a project, issue type or issue is named by its numeric id rather than a key or name. */
export const isId = (value: string) => /^[0-9]+$/u.test(value);
