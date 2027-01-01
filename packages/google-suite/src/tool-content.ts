// What a tool of Docs, Sheets or Slides answers. Google describes its content as an object, but also
// calls it text. Either way it must decode as the resource that was asked for: an unreadable answer
// is never an empty one.
import { Schema } from "effect";

export const toolContent = <A extends object>(
  resource: Schema.Codec<A, unknown>
) =>
  Schema.Struct({
    content: Schema.Union([resource, Schema.fromJsonString(resource)]),
  });
