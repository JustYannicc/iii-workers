import { Schema } from "effect";

// These errors carry only a tag. Never return message content or publisher details.
export const deliveryFailure = <Tag extends string>(tag: Tag) => {
  class Failure extends Schema.TaggedError<Failure>()(tag, {}) {}
  return Failure;
};
