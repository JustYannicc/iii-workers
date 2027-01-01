// Apple's public podcast directory, which needs no key: finding a show by its name. The words go
// to Apple; nothing the person follows does.
import { Duration, Effect, Schema } from "effect";
import type { Types } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { looksLikeAddress } from "./address-like.ts";
import { DirectoryUnavailable, search } from "./contracts.ts";

const webFetch = defineFunction({
  description:
    "One outbound HTTP request through the address guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    max_bytes: Schema.Int,
    response_format: Schema.Literal("text"),
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    body: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});

const Listing = Schema.Struct({
  artistName: Schema.optionalKey(Schema.String),
  artworkUrl600: Schema.optionalKey(Schema.String),
  collectionName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  feedUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  trackCount: Schema.optionalKey(Schema.Int),
});
const Found = Schema.fromJsonString(
  Schema.Struct({ results: Schema.Array(Listing) })
);

const hasText = (value: string | null | undefined): value is string =>
  (value?.trim() ?? "") !== "";

/** A show Apple lists, when it has a feed: some play in Apple's own app only. */
const listed = ({
  artistName,
  artworkUrl600,
  collectionName,
  feedUrl,
  trackCount,
}: typeof Listing.Type) => {
  if (!(hasText(feedUrl) && hasText(collectionName))) {
    return;
  }
  const show: Types.Mutable<(typeof search.output.Type)["podcasts"][number]> = {
    address: feedUrl,
    title: collectionName,
  };
  if (artistName !== undefined) {
    show.author = artistName;
  }
  if (trackCount !== undefined) {
    show.episodes = trackCount;
  }
  if (artworkUrl600 !== undefined) {
    show.image = artworkUrl600;
  }
  return show;
};

const silent = () => new DirectoryUnavailable({ reason: "no_answer" });

export const searchLive = implement(search, ({ limit = 10, query }) =>
  Effect.gen(function* searching() {
    if (looksLikeAddress(query)) {
      return yield* new DirectoryUnavailable({ reason: "not_a_name" });
    }
    const url = new URL("https://itunes.apple.com/search");
    url.search = new URLSearchParams({
      limit: String(limit),
      media: "podcast",
      term: query,
    }).toString();
    const answer = yield* call(
      webFetch,
      {
        max_bytes: 2_000_000,
        response_format: "text",
        timeout_ms: 10_000,
        url: url.href,
      },
      { timeout: Duration.seconds(15) }
    ).pipe(Effect.mapError(silent));
    // Apple answers 403 once asked too often in a minute.
    if (answer.status === 403 || answer.status === 429) {
      return yield* new DirectoryUnavailable({ reason: "busy" });
    }
    const { results } = yield* Schema.decodeUnknownEffect(Found)(
      answer.ok ? answer.body : undefined
    ).pipe(Effect.mapError(silent));
    const podcasts = results.flatMap((each) => listed(each) ?? []);
    const left_out = results.length - podcasts.length;
    const more = results.length >= limit;
    (yield* EvlogLogger).set({
      podcasts: { found: podcasts.length, left_out, more },
    });
    return { left_out, more, podcasts };
  })
);
