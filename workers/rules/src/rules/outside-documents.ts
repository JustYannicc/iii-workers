// Writing into a document tells everyone who can read it. Who can is Google's to say
// (google-drive::files::readers); this rule says what follows from it.
import { Effect, Schema } from "effect";

import { defineRule, holds, skips } from "../rule.ts";
import type { DocumentFinding } from "../rule.ts";

const WHY: Readonly<Record<Exclude<DocumentFinding, "fine">, string>> = {
  anyone:
    "strangers can read this document, through its link or because it is published, so writing into it tells them",
  stranger:
    "this document is not yours and was never edited from this account, so writing into it sends others the text. After this, agents may write in this document without asking",
  unsaid:
    "Google does not say who can read this document, so writing into it may tell strangers",
};

export const outsideDocuments = defineRule({
  // Nothing found is no permission: the rest of the call is not this rule's to judge.
  decide: (call) => {
    const found = call.looked?.document;
    return found === undefined || found === "fine" ? skips : holds(WHY[found]);
  },
  examples: [
    {
      call: {
        document: "fine",
        function: "google-docs::text::append",
        kind: "agent",
      },
      expect: "skip",
      says: "An agent writing into your own document, or into one you have edited before, is not stopped by this rule.",
    },
    {
      call: {
        document: "stranger",
        function: "google-docs::text::append",
        kind: "agent",
      },
      expect: "hold",
      says: "An agent writing into somebody else's document that you never edited is stopped for a person.",
    },
    {
      call: {
        document: "anyone",
        function: "google-sheets::values::update",
        kind: "agent",
      },
      expect: "hold",
      says: "An agent writing into a sheet that anyone with the link can read is stopped for a person, even when it is yours.",
    },
    {
      call: {
        document: "unsaid",
        function: "google-slides::text::insert",
        kind: "agent",
      },
      expect: "hold",
      says: "When Google does not say who can read a presentation, writing into it is stopped for a person.",
    },
    {
      call: { function: "google-docs::text::append", kind: "worker" },
      expect: "skip",
      says: "Another of our apps writing into a document is not this rule's business.",
    },
  ],
  functions: ["google-docs::*", "google-sheets::*", "google-slides::*"],
  functionsMean:
    "Check only calls to these functions, with * for any text, which write into a Google document they are given.",
  modeMeans:
    "on asks you about writes into such documents, while watch only logs them and off stops looking, so that you are asked about every call the approval gate wants judged.",
  id: "outside-documents",
  params: {
    fields: Schema.Array(Schema.String)
      .annotate({
        description:
          "The names under which these functions take the document's id.",
        title: "Where the document is",
      })
      .pipe(
        Schema.withDecodingDefaultKey(
          Effect.succeed([
            "destination_spreadsheet_id",
            "document_id",
            "presentation_id",
            "spreadsheet_id",
          ])
        )
      ),
  },
  sentence:
    "An AI agent that writes into a Google document strangers can read, or into somebody else's that this account never edited, is stopped for a person; one strangers can read stops it every time.",
  title: "Writing into documents of others",
  help: "Ask you before an AI agent writes into a Google document that strangers can read, or into somebody else's that your account never edited.",
});
