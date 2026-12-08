// Google Docs in memory, for the stand-in (packages/google-suite/live/stand-in.ts): documents.get,
// documents.create and documents.batchUpdate, per account, in the shapes Google documents. A batch
// applies all its requests or none; with writeMode SUGGEST it records them as one suggestion that
// acceptSuggestion applies later. The parts are in live/fake/.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents
import { Schema } from "effect";
import type { Answer } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { content } from "./fake/content.ts";
import type { Doc } from "./fake/model.ts";
import { blank, fresh, RefusedError } from "./fake/model.ts";
import { more } from "./fake/more.ts";
import { documentOf } from "./fake/render.ts";
import { threads } from "./fake/threads.ts";

const appliers = { ...content, ...more, ...threads };

const accounts = new Map<string, Map<string, Doc>>();
const docsOf = (account: string) => {
  const known = accounts.get(account);
  if (known !== undefined) {
    return known;
  }
  const welcome = blank(
    "Welcome",
    `Welcome\nThis is the ${account} account's first document.\n`
  );
  welcome.positioned.push("kix.positioned1");
  const docs = new Map([["welcome", welcome]]);
  accounts.set(account, docs);
  return docs;
};

const refuse = (status: number, message: string): Answer => ({
  body: { error: { code: status, message, status: "INVALID_ARGUMENT" } },
  status,
});

const Batch = Schema.Struct({
  requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  writeControl: Schema.optionalKey(
    Schema.Struct({
      requiredRevisionId: Schema.optionalKey(Schema.String),
      writeMode: Schema.optionalKey(Schema.String),
    })
  ),
});

const SuggestionId = Schema.Struct({ suggestionId: Schema.String });

/** One request, and its reply; accepting a suggestion applies what it held. */
const apply = (
  doc: Doc,
  request: Readonly<Record<string, unknown>>
): unknown => {
  const [kind = "", body] = Object.entries(request)[0] ?? [];
  if (
    kind === "acceptSuggestion" ||
    kind === "rejectSuggestion" ||
    kind === "deleteSuggestion"
  ) {
    const { suggestionId } = Schema.decodeUnknownSync(SuggestionId)(body);
    const suggestion = doc.suggestions.find(
      (each) => each.suggestionId === suggestionId
    );
    if (suggestion === undefined || suggestion.status !== "OPEN") {
      throw new RefusedError(`No open suggestion ${suggestionId}.`);
    }
    if (kind === "acceptSuggestion") {
      for (const held of suggestion.requests) {
        apply(doc, held);
      }
    }
    suggestion.status = kind === "acceptSuggestion" ? "ACCEPTED" : "REJECTED";
    if (kind === "deleteSuggestion") {
      doc.suggestions = doc.suggestions.filter((each) => each !== suggestion);
    }
    return {};
  }
  const applier = appliers[kind];
  if (applier === undefined) {
    throw new RefusedError(`The fake does not know ${kind}.`);
  }
  return applier(doc, body);
};

const batchUpdate = (
  docs: Map<string, Doc>,
  id: string,
  doc: Doc,
  sent: unknown
): Answer => {
  const batch = Schema.decodeUnknownSync(Batch)(sent);
  const required = batch.writeControl?.requiredRevisionId;
  if (required !== undefined && required !== `rev-${doc.revision}`) {
    return refuse(
      400,
      `The required revision ID '${required}' does not match the latest revision.`
    );
  }
  // All or none: work on a copy and keep it only when every request applied.
  const copy = structuredClone(doc);
  try {
    let suggested: string[] = [];
    let replies: unknown[];
    if (batch.writeControl?.writeMode === "SUGGEST") {
      // Checked on a throwaway copy, so a suggestion Google would refuse is refused now.
      const trial = structuredClone(copy);
      for (const request of batch.requests) {
        apply(trial, request);
      }
      const suggestionId = fresh("suggest.");
      copy.suggestions.push({
        posts: [],
        requests: [...batch.requests],
        status: "OPEN",
        suggestionId,
        summary: `Suggested: ${batch.requests.map((each) => Object.keys(each).join("")).join(", ")}`,
      });
      suggested = [suggestionId];
      replies = batch.requests.map(() => ({}));
    } else {
      replies = batch.requests.map((request) => apply(copy, request));
    }
    copy.revision += 1;
    docs.set(id, copy);
    return {
      body: {
        documentId: id,
        replies,
        suggestionResponses: batch.requests.map(() => ({
          createdSuggestionIds: suggested,
        })),
        writeControl: { requiredRevisionId: `rev-${copy.revision}` },
      },
      status: 200,
    };
  } catch (error) {
    if (error instanceof RefusedError) {
      return refuse(400, `Invalid requests: ${error.message}`);
    }
    throw error;
  }
};

// A route the fake does not know; the stand-in answers 404.
const UNKNOWN: Answer | undefined = undefined;

const Created = Schema.Struct({ title: Schema.optionalKey(Schema.String) });

const fake: Fake = {
  answer: (sent) => {
    const docs = docsOf(sent.account);
    if (sent.method === "POST" && sent.path === "/v1/documents") {
      const id = fresh("made");
      const { title = "" } = Schema.decodeUnknownSync(Created)(sent.body);
      const doc = blank(title === "" ? "Untitled document" : title, "\n");
      docs.set(id, doc);
      return {
        body: documentOf(id, doc, { comments: false, tabs: false }),
        status: 200,
      };
    }
    const match =
      /^\/v1\/documents\/(?<id>[^/:]+)(?<batch>:batchUpdate)?$/u.exec(
        sent.path
      );
    if (match === null) {
      return UNKNOWN;
    }
    const id = decodeURIComponent(match.groups?.id ?? "");
    const doc = docs.get(id);
    if (doc === undefined) {
      return refuse(404, "Requested entity was not found.");
    }
    if (match.groups?.batch === undefined) {
      return sent.method === "GET"
        ? {
            body: documentOf(id, doc, {
              comments:
                sent.query?.commentsViewMode === "COMMENTS_VIEW_MODE_INCLUDED",
              tabs: sent.query?.includeTabsContent === "true",
            }),
            status: 200,
          }
        : UNKNOWN;
    }
    return sent.method === "POST"
      ? batchUpdate(docs, id, doc, sent.body)
      : UNKNOWN;
  },
  service: "google-docs",
};

export default fake;
