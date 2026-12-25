// The handlers of what stays the person's own. Each names nobody: Confluence takes the account the
// request comes from.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  bodyOf,
  listOf,
  RawContent,
  RawSpace,
  spaceIdOf,
  summaryOf,
} from "./content.ts";
import { InputRefused, SpaceNotFound } from "./contracts.ts";
import {
  createDraft,
  MadeNotDraft,
  unwatchLabel,
  unwatchPage,
  unwatchSpace,
  watchLabel,
  watchPage,
  watchSpace,
} from "./contracts/own.ts";
import { service } from "./service.ts";
import { siteOf } from "./site.ts";

type At = Effect.Success<ReturnType<typeof siteOf>>;

/** The one request of each: a kind of thing, which one, and whether the account watches it. */
const watch = (
  at: At,
  kind: "content" | "label" | "space",
  what: string,
  watching: boolean
) =>
  at
    .send({
      method: watching ? "POST" : "DELETE",
      params: { kind, what },
      path: `${at.v1}/user/watch/{kind}/{what}`,
    })
    .pipe(Effect.as({ watching }));

/** The key v1 knows a space by, from its key or its id: a number is read as an id everywhere. */
const keyOf = (at: At, space: string) =>
  at
    .send({
      method: "GET",
      path: `${at.v2}/spaces`,
      query: /^\d+$/u.test(space) ? { ids: space } : { keys: space },
    })
    .pipe(
      service.as(listOf(RawSpace)),
      Effect.flatMap(({ results }) => {
        const found = results.find(({ id, key }) => [id, key].includes(space));
        return found === undefined
          ? Effect.fail(new SpaceNotFound({ space }))
          : Effect.succeed(found.key);
      })
    );

const watchPageLive = implement(watchPage, (input) =>
  Effect.gen(function* watchPageHandler() {
    const at = yield* siteOf(input, { content: input.id });
    return yield* watch(at, "content", input.id, true);
  })
);

const unwatchPageLive = implement(unwatchPage, (input) =>
  Effect.gen(function* unwatchPageHandler() {
    const at = yield* siteOf(input, { content: input.id });
    return yield* watch(at, "content", input.id, false);
  })
);

const watchSpaceLive = implement(watchSpace, (input) =>
  Effect.gen(function* watchSpaceHandler() {
    const at = yield* siteOf(input, { space: input.space });
    return yield* watch(at, "space", yield* keyOf(at, input.space), true);
  })
);

const unwatchSpaceLive = implement(unwatchSpace, (input) =>
  Effect.gen(function* unwatchSpaceHandler() {
    const at = yield* siteOf(input, { space: input.space });
    return yield* watch(at, "space", yield* keyOf(at, input.space), false);
  })
);

const watchLabelLive = implement(watchLabel, (input) =>
  Effect.gen(function* watchLabelHandler() {
    const at = yield* siteOf(input);
    return yield* watch(at, "label", input.label, true);
  })
);

const unwatchLabelLive = implement(unwatchLabel, (input) =>
  Effect.gen(function* unwatchLabelHandler() {
    const at = yield* siteOf(input);
    return yield* watch(at, "label", input.label, false);
  })
);

const createDraftLive = implement(createDraft, (input) =>
  Effect.gen(function* createDraftHandler() {
    const log = yield* EvlogLogger;
    const isPost = input.kind === "blogpost";
    if (isPost && input.parent_id !== undefined) {
      return yield* new InputRefused({
        reason: "A blog post goes under no page: leave parent_id out.",
      });
    }
    const at = yield* siteOf(input, { space: input.space });
    const made = yield* at
      .send({
        body: given({
          body: {
            representation: "storage",
            value: (yield* bodyOf(input)) ?? "",
          },
          parentId: input.parent_id,
          spaceId: yield* spaceIdOf(at, input.space),
          status: "draft",
          title: input.title,
        }),
        method: "POST",
        path: isPost ? `${at.v2}/blogposts` : `${at.v2}/pages`,
      })
      .pipe(service.as(RawContent));
    log.set({ confluence: { draft: made.id } });
    return made.status === "draft"
      ? { ...summaryOf(at, made), parent_id: made.parentId ?? null }
      : yield* new MadeNotDraft({ id: made.id });
  })
);

/** Everything that runs because it reaches nobody else. */
export const own = [
  watchPageLive,
  unwatchPageLive,
  watchSpaceLive,
  unwatchSpaceLive,
  watchLabelLive,
  unwatchLabelLive,
  createDraftLive,
] as const;
