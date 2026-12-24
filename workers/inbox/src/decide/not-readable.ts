import { Data } from "effect";

/** A call waits, and the gate describes it in a way this page can't read. */
export class NotReadable extends Data.TaggedError("NotReadable") {}
