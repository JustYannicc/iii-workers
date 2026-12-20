import { Schema } from "effect";

export class AccountBlocked extends Schema.TaggedError<AccountBlocked>()(
  "AccountBlocked",
  {}
) {}
