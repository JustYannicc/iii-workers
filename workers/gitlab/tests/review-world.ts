// A GitLab that keeps drafts, for the tests of a review: one the person began is there from the start.
import { ServiceUnavailable } from "connect/service";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Option, Schema } from "effect";

import { reviewMrAny } from "../src/contracts.ts";
import { publishesNamed } from "../src/drafts.ts";
import { ok, versionOf } from "./fixtures.ts";
import { approved, HEAD, NOT_FOUND, onMr, world } from "./work-world.ts";

export const lineAt = (new_line: number) => ({
  head_sha: HEAD,
  new_line,
  path: "src/a.ts",
  version: "2",
});
export const THREE = [1, 2, 3].map((line) => ({
  body: `Comment ${line}`,
  on: lineAt(line),
}));
export const review = { ...onMr, comments: THREE };

export const AWAY = new ServiceUnavailable({
  reason: "it is away",
  service: "GitLab",
});
export const LATE = new ServiceUnavailable({
  reason: "GitLab did not answer: it did not answer in time",
  said: {
    args: { kind: { args: {}, id: "said.kind.timeout" } },
    id: "api.not-answered",
  },
  service: "GitLab",
});

const readNote = Schema.decodeUnknownOption(
  Schema.Struct({ note: Schema.String })
);
const readIds = Schema.decodeUnknownOption(
  Schema.Struct({ ids: Schema.Array(Schema.Int) })
);

/** A draft the person began on GitLab's own page. */
export const THEIRS = 4;
/** What else goes on, by the request it goes on with (`POST /draft_notes 6` for the draft that gets that number). */
interface Meanwhile {
  readonly during?: (key: string) => void;
  /** Requests that are failed and carried out all the same. */
  readonly happens?: readonly string[];
  /** Who sends to it, when that is not the worker. */
  readonly owner?: string;
  /** With this one the person submits their review in GitLab: every draft of the account goes out. */
  readonly submitsAt?: string;
}
/**
 * GitLab of that version keeping drafts: it numbers them from 5 on, and `fails` answers a request in its
 * place.
 */
export const keeping = (
  version: string,
  fails: Readonly<Record<string, Answer | ConnectFailure>> = {},
  { during, happens = [], owner, submitsAt }: Meanwhile = {}
) => {
  const drafts = new Set([THEIRS]);
  const texts = new Map([[THEIRS, "Begun in GitLab"]]);
  const published: number[] = [];
  let next = THEIRS;
  const publish = (id: number) => {
    drafts.delete(id);
    published.push(id);
  };
  const act = (at: string, { body }: Sent): Answer => {
    const one = /^(?<verb>PUT|DELETE) \/draft_notes\/(?<id>\d+)/u.exec(at);
    const id = Number(one?.groups?.id);
    if (one !== null && !drafts.has(id)) {
      return NOT_FOUND;
    }
    if (at === "POST /draft_notes") {
      next += 1;
      drafts.add(next);
      texts.set(next, Option.getOrUndefined(readNote(body))?.note ?? "");
      return ok({ id: next });
    }
    if (at === "POST /draft_notes/bulk_publish") {
      // An older GitLab knows no ids, and publishes all there are. A newer one passes over what is no draft.
      const named = Option.getOrUndefined(readIds(body))?.ids ?? [];
      for (const each of [...drafts].filter(
        (draft) => !publishesNamed(version) || named.includes(draft)
      )) {
        publish(each);
      }
    } else if (one?.groups?.verb === "PUT") {
      publish(id);
    } else if (one?.groups?.verb === "DELETE") {
      drafts.delete(id);
    }
    // Publishing and deleting drafts, and approving, answer nothing.
    return { body: null, status: 204 };
  };
  const worker = world(
    (at, request) => {
      // A failure for the draft about to be made goes by the number it would get.
      const key = at === "POST /draft_notes" ? `${at} ${next + 1}` : at;
      during?.(key);
      if (key === submitsAt) {
        for (const id of drafts) {
          publish(id);
        }
      }
      const failure = fails[key];
      if (failure !== undefined && !happens.includes(key)) {
        return failure;
      }
      if (!at.startsWith("GET")) {
        const answer = act(at, request);
        return failure ?? answer;
      }
      if (at === "GET /api/v4/version") {
        return ok({ version });
      }
      return at === "GET /draft_notes"
        ? ok([...drafts].map((id) => ({ id, note: texts.get(id) ?? "" })))
        : undefined;
    },
    {},
    owner
  );
  return {
    drafts: () => [...drafts],
    published,
    send: async (input: typeof reviewMrAny.input.Type = review) =>
      await approved(worker, reviewMrAny, input, true),
    worker,
  };
};
/** The diff its lines were read in is the newest. */
export const NEWEST = { "GET /versions": ok([versionOf(2)]) };
export const NEW = "19.7.0-ee";
export const OLD = "18.4.1";
