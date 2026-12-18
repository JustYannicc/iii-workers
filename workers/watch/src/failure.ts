import { Data } from "effect";

// Only the operation's public message crosses a monitoring boundary.
export class WatchUnavailable extends Data.TaggedError("WatchUnavailable")<{
  readonly message: string;
}> {}
