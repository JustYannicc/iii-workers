import { Schema } from "effect";

export const Namespace = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_-]*$/u)
);
