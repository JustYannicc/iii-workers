// What every read of Dropout shares: whom it reads as, and whether the page is the one asked for
// and arrived whole.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { asServiceFailed, ServiceFailed } from "watching/backend";
import type { Field, Step } from "web-sessions/site";

import { web } from "./service.ts";
import { settings } from "./settings.ts";
import { collectionSteps, dropout, visibleViewer, WITHHELD } from "./site.ts";
import type { Steps } from "./site.ts";

export const problem = (code: string, reason: string) =>
  new ServiceFailed({ code, reason, service: web.id });

export const changed = () =>
  problem(
    "unexpected",
    "Dropout did not show the expected collection, items or page links."
  );

export const invalid = () =>
  problem("refused", "Use a cursor returned for this Dropout list.");

/** A connected account, and the viewer profile its pages must show. */
export const resolve = (asked?: string) =>
  Effect.gen(function* resolveHandler() {
    const { account, sign_in_url, status } = yield* web
      .find(asked)
      .pipe(Effect.mapError(asServiceFailed(web.id)));
    const log = yield* EvlogLogger;
    log.set({ dropout: { account } });
    const signIn = new ServiceFailed({
      code: "sign_in_required",
      reason:
        "Sign in to Dropout in Connections and select the viewer profile for this account.",
      service: web.id,
      sign_in_url,
    });
    if (status !== "connected") {
      return yield* signIn;
    }
    const { profiles } = yield* settings.get;
    const profile = Object.hasOwn(profiles, account)
      ? profiles[account]
      : undefined;
    return { account, profile, signIn };
  });

/** Nobody's account: the public pages as anybody sees them. */
export const visitor = {
  account: undefined,
  profile: undefined,
  signIn: problem(
    "unavailable",
    "Dropout asked for a person before it showed this page to a visitor."
  ),
};

export type Reader =
  | Effect.Success<ReturnType<typeof resolve>>
  | typeof visitor;

export const nullable = Schema.NullOr(Schema.String);
export const matches = Schema.Array(Schema.Struct({}));

/** Who a page is for, as every read asks it. */
export const Standing = Schema.Struct({
  member: nullable,
  profile: nullable,
  signedIn: nullable,
  signedOut: nullable,
  visitor: nullable,
});

const failureFor = (tag: string, signIn: ServiceFailed) => {
  switch (tag) {
    case "NeedsPerson": {
      return signIn;
    }
    case "PageChanged":
    case "UnexpectedPage": {
      return changed();
    }
    case "NotAllowed": {
      return problem(
        "refused",
        "Web sessions refused to open the Dropout page."
      );
    }
    default: {
      return problem(
        "unavailable",
        "Could not reach Dropout through web sessions."
      );
    }
  }
};

/** Opens a page as `reader` and gives what its steps read, once it is known to be theirs. */
export const visit = <
  A extends {
    readonly page: typeof Standing.Type;
    readonly viewers: readonly unknown[];
  },
>(
  reader: Reader,
  [go, ...reads]: Steps,
  schema: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* visiting() {
    const { account, profile, signIn } = reader;
    const steps = [
      go,
      ...(profile === undefined ? [] : [visibleViewer]),
      ...reads,
    ];
    const { answer, results } = yield* dropout
      .run({
        ...(account === undefined ? { guest: true } : { account }),
        intent: "read",
        steps,
      })
      .pipe(
        Effect.flatMap((ran) =>
          dropout
            .as(
              schema,
              "page"
            )(ran.results)
            .pipe(
              Effect.map((read) => ({ answer: read, results: ran.results }))
            )
        ),
        Effect.mapError((error) =>
          error._tag === "PageChanged" &&
          steps[error.step - 1] === visibleViewer
            ? signIn
            : failureFor(error._tag, signIn)
        )
      );
    const { page, viewers } = answer;
    if (
      account !== undefined &&
      (page.signedOut !== null ||
        page.visitor !== null ||
        (profile !== undefined &&
          (viewers.length !== 1 ||
            profile !== page.profile ||
            page.profile.includes(WITHHELD))))
    ) {
      return yield* signIn;
    }
    // A page without a viewer's menu is not one Dropout shows an account.
    if (account !== undefined && page.member === null) {
      return yield* changed();
    }
    return {
      answer,
      /** What else the steps read, by their names; anything unexpected is a page that changed. */
      also: <B>(rest: Schema.Codec<B, unknown>) =>
        dropout.as(rest, "items")(results).pipe(Effect.mapError(changed)),
    };
  });

const Collection = Schema.Struct({
  grids: matches,
  headings: matches,
  links: matches,
  page: Schema.Struct({
    ...Standing.fields,
    browse: nullable,
    card: nullable,
    follows: nullable,
    footer: nullable,
    title: nullable,
  }),
  viewers: matches,
});

/** A page that holds one grid of cards, or many pages of it. */
export interface Source {
  /** What to read on it besides. */
  readonly also?: readonly Step[];
  readonly cardFields?: Readonly<Record<string, Field>>;
  /** What to say when the site sends whoever asks for it to Browse instead. */
  readonly missing?: string;
  readonly path: string;
  /** Its heading, where that is known. */
  readonly title?: string;
}

export const readCollection = (
  reader: Reader,
  { also = [], cardFields, missing, path, title }: Source,
  pageNumber: number
) =>
  Effect.gen(function* reading() {
    const next = `${path}?page=${pageNumber + 1}`;
    const [go, ...reads] = collectionSteps(
      pageNumber === 1 ? path : `${path}?page=${pageNumber}`,
      next,
      cardFields
    );
    const read = yield* visit(reader, [go, ...reads, ...also], Collection);
    const { grids, headings, links, page } = read.answer;
    if (missing !== undefined && page.browse !== null) {
      return yield* problem("not_found", missing);
    }
    // Without its footer a page was cut off: it can lack cards or its link to more.
    if (
      page.footer === null ||
      grids.length !== 1 ||
      headings.length !== 1 ||
      page.title === null ||
      page.title.trim() === "" ||
      (title !== undefined && page.title.toLowerCase() !== title.toLowerCase())
    ) {
      return yield* changed();
    }
    // At most one link to more, and only to the next page of this collection.
    if (links.length > 1 || (links.length === 1) !== (page.follows !== null)) {
      return yield* changed();
    }
    return {
      also: read.also,
      /** A signed-in viewer's page without a card anywhere or a link to more. */
      empty: page.signedIn !== null && page.card === null && links.length === 0,
      more: links.length === 1,
      title: page.title,
    };
  });
