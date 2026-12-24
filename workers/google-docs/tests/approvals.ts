// The worker behind stand-ins for connect and approval-gate, for the functions that ask.
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { askingOf } from "google-suite/testing";
import { serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { DOCUMENT, edited, functions } from "./fixture.ts";

interface Author {
  readonly anonymous?: boolean;
  readonly displayName?: string;
  readonly me?: boolean;
}
const ADA: Author = { displayName: "Ada" };
const post = (id: string, content: string, author = ADA) => ({
  author,
  content,
  postId: id,
});

const WORDS = "x".repeat(250);

/** The document with a thread of every kind these functions act on. */
export const THERE = {
  ...DOCUMENT,
  comments: [
    {
      commentId: "c1",
      headPost: post("p1", "Is this right?"),
      replies: [
        post("p2", "Yes", { displayName: "Bo", me: true }),
        { ...post("p3", "Gone"), deleted: true },
        post("p4", "No", { anonymous: true }),
      ],
      status: "OPEN",
    },
    { commentId: "c2", headPost: post("p5", WORDS), status: "OPEN" },
  ],
  suggestions: [
    {
      headPost: post("p6", ""),
      replies: [post("p7", "Why?", { displayName: "Bo" })],
      status: "OPEN",
      suggestionId: "s1",
      summaryText: "Add: tomatoes",
    },
  ],
};

/** A document as Google answers it. */
const thereOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

/** What Google has, and what it answers an edit. */
interface Google {
  readonly document?: Parameters<typeof thereOf>[0];
  readonly replies?: readonly unknown[];
}
const answering =
  ({ document = THERE, replies = [{}] }: Google) =>
  ({ method }: Sent): Answer =>
    method === "GET"
      ? { body: thereOf(document), status: 200 }
      : edited([...replies]);

const gate = new GateStandIn();
export const asking = askingOf(gate, (google: Google = {}) =>
  withConnect(
    Layer.mergeAll(functions(), serve(gate.consume)),
    answering(google),
    { caller: { worker: "harness" } }
  )
);
export const { asked, linesOf } = asking;
