// What a fake of one Google API gives the stand-in (live/stand-in.ts): the service it plays, and
// its answer to each request connect would send. Fakes keep their state in memory, per account,
// and answer in the shapes Google documents.
import type { Answer, Sent } from "signalbox-connect/testing";

export interface Fake {
  /** The service id, such as gmail. */
  readonly service: string;
  /** The answer to one request, or undefined for a route the fake does not know (a 404). */
  readonly answer: (
    sent: Sent & { readonly account: string }
  ) => Answer | undefined;
}
