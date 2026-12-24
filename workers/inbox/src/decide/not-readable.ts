import { Data } from "effect";

/** The gate lists the call, or one that may be it, in a way this page can't read. */
export class NotReadable extends Data.TaggedError("NotReadable") {}
