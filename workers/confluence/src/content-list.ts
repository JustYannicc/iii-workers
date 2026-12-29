// Confluence's lists of a site's pages and blog posts, newest version first: one answer of one, each
// record read by itself, and what a failure of it means. changed-content.ts says what is new in them.
import { sendingAs } from "atlassian";
import { UnexpectedAnswer } from "connect/service";
import { Effect, Option, Schema } from "effect";

import { answeredAt, ifReadable, UtcTime } from "./confluence-time.ts";
import { service } from "./service.ts";
import { cursorOf } from "./site.ts";

// The last of an answer's versions, the latest of which says how far down it reaches: one alone could
// be out of its place.
export const LAST_FEW = 3;
const LIMIT = 429;

const API = "/ex/confluence/{cloudId}/wiki/api/v2";
// Without a status Confluence lists current and archived pages, and current blog posts: never a draft,
// nor what is in the trash.
const LISTS = {
  blogpost: `${API}/blogposts`,
  page: `${API}/pages`,
} as const;
export type Content = keyof typeof LISTS;

const contentIn = Schema.decodeUnknownOption(
  Schema.Struct({
    createdAt: ifReadable(UtcTime),
    id: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)),
    spaceId: ifReadable(
      Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u))
    ),
    version: Schema.Struct({
      authorId: ifReadable(Schema.String),
      createdAt: UtcTime,
      number: Schema.Int,
    }),
  })
);
type Listed = Option.Option.Value<ReturnType<typeof contentIn>>;
const idIn = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

/** The account a request goes as, the site it goes to, and which of its lists. */
export interface At {
  readonly account: string;
  readonly cloudId: string;
  readonly content: Content;
  /** The account is an API token. */
  readonly token: boolean;
}

const Answered = Schema.Struct({
  _links: Schema.optionalKey(
    Schema.Struct({ next: Schema.optionalKey(Schema.String) })
  ),
  results: Schema.Array(Schema.Unknown),
});

/** A failure of a request, as far as it is looked at. */
export interface Failed {
  readonly _tag: string;
  readonly message: string;
  readonly retry_after?: number | undefined;
  readonly status?: number;
}
/** Whether a site answered with its limit, which holds for every request to it. */
export const isLimit = ({ status }: Failed) => status === LIMIT;
/** Whether a failure is one site's alone. A sign-in that ended is not. */
export const isOfOneSite = ({ _tag }: Failed) =>
  [
    "AnswerTooLarge",
    "ServiceRefused",
    "ServiceUnavailable",
    "UnexpectedAnswer",
  ].includes(_tag);

/** One answer of the list, each record read by itself. */
export const readList = (
  { account, cloudId, content, token }: At,
  limit: number,
  next?: string
) =>
  Effect.gen(function* readOne() {
    const { body, headers } = yield* sendingAs(service, token).sendWithHeaders({
      account,
      method: "GET",
      params: { cloudId },
      path: LISTS[content],
      // The sort goes with the cursor too: left out there, Confluence ended a list early
      // (https://jira.atlassian.com/browse/CONFCLOUD-78167, fixed since).
      query: { cursor: next, limit, sort: "-modified-date" },
    });
    const { _links, results } = yield* Effect.succeed(body).pipe(
      service.as(Answered)
    );
    const answered = answeredAt(headers);
    if (answered === undefined) {
      // This machine's clock in its place could be ahead, and what lies between be lost.
      return yield* new UnexpectedAnswer({
        reason: "the answer does not say when it was given",
        service: "Confluence",
      });
    }
    const read: Listed[] = [];
    const unreadable: string[] = [];
    for (const raw of results) {
      const one = Option.getOrUndefined(contentIn(raw));
      if (one === undefined) {
        unreadable.push(Option.getOrUndefined(idIn(raw))?.id ?? "unknown");
      } else {
        read.push(one);
      }
    }
    return {
      answered,
      next: cursorOf(_links?.next) ?? undefined,
      read,
      // How far down it reaches; undefined when it shows nothing to go by.
      reached: read
        .slice(-LAST_FEW)
        .map(({ version }) => version.createdAt)
        .toSorted()
        .at(-1),
      unreadable,
    };
  });
export type Answer = Effect.Success<ReturnType<typeof readList>>;
