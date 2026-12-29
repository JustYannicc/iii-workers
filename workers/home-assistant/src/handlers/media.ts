// Searching and browsing what the players can play: through Music Assistant when Home Assistant
// has it, else through a player that searches itself.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { fromLayer } from "smart-home/backend";
import { NotFound, Refused } from "smart-home/errors";
import type { Found } from "smart-home/shapes";

import { browse, search } from "../contracts.ts";
import { HomeAssistant } from "../ha/backend.ts";
import type { RawState } from "../ha/raw.ts";
import { entityId } from "../ids.ts";
import { domainOf, text } from "../model.ts";
import { bounds, page, rawStates, read, registry, runAction } from "./home.ts";

const MUSIC_ASSISTANT = "music_assistant";
// Home Assistant's media player feature bit for searching.
const SEARCH = 4_194_304;

interface AssistantSearchData {
  config_entry_id: string;
  limit: number;
  media_type?: string[];
  name: string;
}

interface PlayerSearchData {
  search_query: string;
  media_filter_classes?: string[];
}

interface BrowseMediaRequest {
  entity_id: string;
  media_content_id?: string;
  media_content_type?: string;
  type: "media_player/browse_media";
}

/** A list as it is; anything else holds nothing. */
const items = (value: Schema.Json | undefined): readonly Schema.Json[] =>
  Schema.is(Schema.Array(Schema.Json))(value) ? value : [];

const has = (features: number, bit: number) =>
  Math.floor(features / bit) % 2 === 1;

const players = (raw: readonly RawState[]) =>
  raw.filter((state) => domainOf(state.entity_id) === "media_player");

const browseItem = (raw: Schema.Json): Found | null => {
  if (!Schema.is(Schema.JsonObject)(raw)) {
    return null;
  }
  const id = text(raw.media_content_id);
  return id === null
    ? null
    : {
        canPlay: raw.can_play === true,
        id,
        kind: text(raw.media_class),
        subtitle: null,
        title: text(raw.title) ?? id,
        type: text(raw.media_content_type),
      };
};

const assistantItem = (raw: Schema.Json): Found | null => {
  if (!Schema.is(Schema.JsonObject)(raw)) {
    return null;
  }
  const uri = text(raw.uri);
  const artists = items(raw.artists).flatMap((artist) => {
    if (!Schema.is(Schema.JsonObject)(artist)) {
      return [];
    }
    const name = text(artist.name);
    return name === null ? [] : [name];
  });
  return uri === null
    ? null
    : {
        canPlay: true,
        id: uri,
        kind: text(raw.media_type),
        subtitle: artists.length > 0 ? artists.join(", ") : null,
        title: text(raw.name) ?? uri,
        type: text(raw.media_type),
      };
};

const isFound = (item: Found | null): item is Found => item !== null;

/** Music Assistant's config entry, or null when Home Assistant has none. */
const assistantEntry = Effect.gen(function* entry() {
  const ha = yield* HomeAssistant;
  const entries = yield* (
    ha
      .request({ domain: MUSIC_ASSISTANT, type: "config_entries/get" })
      // An error: Music Assistant is not set up. Unavailable stays a failure, not "not set up".
      .pipe(Effect.catchTag("HaError", () => Effect.succeed([])))
  );
  const [first] = items(entries);
  return Schema.is(Schema.JsonObject)(first) ? text(first.entry_id) : null;
});

/**
 * Music Assistant's results up to the end of the page and one more, each kind (artists, albums,
 * tracks, …) in its order: asked for more, each kind only grows at its end, so the pages before
 * stay as they were.
 */
const searchAssistant = (
  entry: string,
  query: string,
  type: string | undefined,
  end: number
) => {
  const data: AssistantSearchData = {
    config_entry_id: entry,
    limit: end + 1,
    name: query,
  };
  if (type !== undefined) {
    data.media_type = [type];
  }
  return runAction({
    action: "music_assistant.search",
    data: Schema.decodeUnknownSync(Schema.JsonObject)(data),
    response: true,
  }).pipe(
    Effect.map((response) => {
      const groups = Schema.is(Schema.JsonObject)(response)
        ? Object.values(response)
        : items(response);
      return groups
        .flatMap((group) => items(group).map(assistantItem))
        .filter(isFound);
    })
  );
};

export const searchLive = implement(
  search,
  ({ player, query, type, ...paging }) =>
    Effect.gen(function* searchMedia() {
      yield* fromLayer();
      const log = yield* EvlogLogger;
      const { end } = yield* bounds(paging);
      const named = player === undefined ? undefined : yield* entityId(player);
      const entry = yield* assistantEntry;
      if (entry !== null) {
        const found = yield* searchAssistant(entry, query, type, end);
        const { items: results, next } = yield* page(found, paging);
        log.set({ home: { results: results.length, via: MUSIC_ASSISTANT } });
        return { next_cursor: next, results };
      }
      const [reg, raw] = yield* Effect.all([registry, rawStates], {
        concurrency: "unbounded",
      });
      const searcher = players(raw).find(
        (state) =>
          (named === undefined || state.entity_id === named) &&
          (has(Number(state.attributes.supported_features ?? 0), SEARCH) ||
            reg.entities.get(state.entity_id)?.platform === MUSIC_ASSISTANT)
      )?.entity_id;
      if (searcher === undefined) {
        return yield* new Refused({
          reason:
            player === undefined
              ? "no player here can search; add Music Assistant to Home Assistant, or name a player that can"
              : `${player} cannot search`,
        });
      }
      const data: PlayerSearchData = {
        search_query: query,
      };
      if (type !== undefined) {
        data.media_filter_classes = [type];
      }
      const response = yield* runAction({
        action: "media_player.search_media",
        data: Schema.decodeUnknownSync(Schema.JsonObject)(data),
        response: true,
        target: { entities: [searcher] },
      });
      const forPlayer = Schema.is(Schema.JsonObject)(response)
        ? response[searcher]
        : null;
      const playerResult = Schema.is(Schema.JsonObject)(forPlayer)
        ? forPlayer.result
        : null;
      const { items: results, next } = yield* page(
        items(playerResult).map(browseItem).filter(isFound),
        paging
      );
      log.set({
        home: {
          players: 1,
          results: results.length,
          via: "media_player",
        },
      });
      return { next_cursor: next, results };
    })
);

export const browseLive = implement(browse, ({ id, player, type, ...paging }) =>
  Effect.gen(function* browseMedia() {
    yield* fromLayer();
    const checked = yield* entityId(player);
    const raw = yield* rawStates;
    if (!players(raw).some((state) => state.entity_id === checked)) {
      return yield* new NotFound({ id: player, kind: "entity" });
    }
    yield* bounds(paging);
    // The id and type are the player's own, handed back as fields of browse_media, never a command.
    const request: BrowseMediaRequest = {
      entity_id: checked,
      type: "media_player/browse_media",
    };
    if (id !== undefined) {
      request.media_content_id = id;
    }
    if (type !== undefined) {
      request.media_content_type = type;
    }
    const answer = yield* read(
      Schema.decodeUnknownSync(Schema.JsonObject)(request),
      () => new NotFound({ id: player, kind: "entity" })
    );
    const node: Schema.JsonObject = Schema.is(Schema.JsonObject)(answer)
      ? answer
      : {};
    const { items: children, next } = yield* page(
      items(node.children).map(browseItem).filter(isFound),
      paging
    );
    const log = yield* EvlogLogger;
    log.set({ home: { children: children.length, players: 1 } });
    return { children, next_cursor: next, title: text(node.title) ?? player };
  })
);
