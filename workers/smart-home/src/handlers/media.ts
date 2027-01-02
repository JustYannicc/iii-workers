// Media players: what plays where, playing something there, searching and browsing.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { NotFound, Refused } from "../contracts/errors.ts";
import { browse, control, play, players, search } from "../contracts/media.ts";
import type { Player } from "../contracts/media.ts";
import type { State } from "../contracts/shapes.ts";
import { setWhenPresent } from "../model.ts";
import { ask, backendOf, join, pageOf, split, usable } from "../router.ts";
import type { InputOf } from "../router.ts";
import { refuseWithheld } from "../withheld.ts";
import {
  afterActing,
  afterStep,
  everyState,
  guardSensitive,
  judgedAgain,
  runAction,
  statesById,
} from "./home.ts";

// The media player feature bits the backends report (Home Assistant's numbering).
const ANNOUNCE = 1_048_576;
const SEARCH = 4_194_304;

const MUSIC_ASSISTANT = "music_assistant";

const isText = Schema.is(Schema.String);
const isNumber = Schema.is(Schema.Finite);
const isFlag = Schema.is(Schema.Boolean);
const isIds = Schema.is(Schema.Array(Schema.String));

// What each way of playing sends with its action.
const Announcement = Schema.Struct({
  announce_volume: Schema.optionalKey(Schema.Finite),
  url: Schema.String,
});
const AssistantPlay = Schema.Struct({
  enqueue: Schema.String,
  media_id: Schema.String,
  media_type: Schema.optionalKey(Schema.String),
  radio_mode: Schema.optionalKey(Schema.Boolean),
});
const PlayerPlay = Schema.Struct({
  announce: Schema.optionalKey(Schema.Boolean),
  enqueue: Schema.optionalKey(Schema.String),
  extra: Schema.optionalKey(Schema.Struct({ volume: Schema.Finite })),
  media_content_id: Schema.String,
  media_content_type: Schema.String,
});

const str = (value: Schema.Json | undefined) => (isText(value) ? value : null);
const num = (value: Schema.Json | undefined) =>
  isNumber(value) ? value : null;
const has = (features: number, bit: number) =>
  Math.floor(features / bit) % 2 === 1;

/** An entity's backend prefix, to name the players of a group in layer ids. */
const prefixOf = (id: string) => id.slice(0, id.indexOf(":") + 1);

export const playerOf = (state: State): Player => {
  const a = state.attributes;
  const features = num(a.supported_features) ?? 0;
  const { platform } = state;
  return {
    album: str(a.media_album_name),
    app: str(a.app_name),
    area: state.area,
    artist: str(a.media_artist),
    canAnnounce: has(features, ANNOUNCE) || platform === MUSIC_ASSISTANT,
    canSearch: has(features, SEARCH) || platform === MUSIC_ASSISTANT,
    contentId: str(a.media_content_id),
    duration: num(a.media_duration),
    entity: state.entity,
    group: isIds(a.group_members)
      ? a.group_members.map((m) => `${prefixOf(state.entity)}${m}`)
      : [],
    muted: isFlag(a.is_volume_muted) ? a.is_volume_muted : null,
    name: state.name,
    platform,
    position: num(a.media_position),
    source: str(a.source),
    state: state.state,
    title: str(a.media_title),
    volume: num(a.volume_level),
  };
};

const playersOf = (states: readonly State[]) =>
  states.flatMap((state) =>
    state.kind === "media_player" ? [playerOf(state)] : []
  );

const readPlayers = (only: readonly string[]) =>
  statesById(only).pipe(Effect.map(playersOf));

export const requirePlayers = (entities: readonly string[]) =>
  Effect.gen(function* require() {
    const found = yield* readPlayers(entities);
    for (const entity of entities) {
      if (!found.some((player) => player.entity === entity)) {
        return yield* new NotFound({ id: entity, kind: "entity" });
      }
    }
    return found;
  });

export const playersLive = implement(players, ({ area, cursor, limit }) =>
  Effect.gen(function* list() {
    const { problems, states } = yield* everyState;
    const found = playersOf(states).filter(
      (player) => area === undefined || player.area === area
    );
    const log = yield* EvlogLogger;
    log.set({ home: { byArea: area !== undefined, players: found.length } });
    const { next_cursor, page } = pageOf(found, cursor, limit);
    return { next_cursor, players: page, problems };
  })
);

const isAddress = (media: string) => /^https?:\/\//iu.test(media);

const guessType = (media: string, type: string | undefined) => {
  if (type !== undefined) {
    return type;
  }
  const spotify =
    /^spotify:(?<kind>track|album|artist|playlist|episode|show):/u.exec(media);
  return spotify?.groups?.kind ?? "music";
};

export const playLive = implement(play, (input) =>
  Effect.gen(function* playMedia() {
    const log = yield* EvlogLogger;
    const targets = yield* requirePlayers(input.players);
    const viaAssistant = targets.every(
      (player) => player.platform === MUSIC_ASSISTANT
    );
    const target = { entities: [...input.players] };
    // Check the whole request before changing even the volume.
    const send = (action: string, data: Record<string, Schema.Json>) =>
      Effect.gen(function* playAfterChecks() {
        const reached = yield* guardSensitive(action, target, undefined, data);
        if (input.volume !== undefined && input.announce !== true) {
          const volume = { volume_level: input.volume };
          const volumeAction = "media_player.volume_set";
          const playersReached = yield* guardSensitive(
            volumeAction,
            target,
            undefined,
            volume
          );
          yield* runAction(
            { action: volumeAction, data: volume, target },
            playersReached
          );
          const ran = "the volume is set";
          const again = yield* judgedAgain(ran, action, target, data);
          return yield* runAction({ action, data, target }, again).pipe(
            Effect.mapError(afterStep(ran))
          );
        }
        return yield* runAction({ action, data, target }, reached);
      });
    // A media type that speaks a command to an assistant is judged with the data it is sent in.
    const type = guessType(input.media, input.type);
    log.set({
      home: {
        announce: input.announce === true,
        players: input.players.length,
        type,
        via: viaAssistant ? MUSIC_ASSISTANT : "media_player",
      },
    });
    if (viaAssistant && input.announce === true) {
      if (!isAddress(input.media)) {
        return yield* new Refused({
          reason: "an announcement is an http(s) address of a clip",
        });
      }
      const announcement: Types.Mutable<typeof Announcement.Type> = {
        url: input.media,
      };
      if (input.volume !== undefined) {
        announcement.announce_volume = Math.round(input.volume * 100);
      }
      yield* send("music_assistant.play_announcement", announcement);
    } else if (viaAssistant) {
      const playing: Types.Mutable<typeof AssistantPlay.Type> = {
        enqueue: input.enqueue ?? "replace",
        media_id: input.media,
      };
      if (input.type !== undefined) {
        playing.media_type = input.type;
      }
      if (input.radio !== undefined) {
        playing.radio_mode = input.radio;
      }
      yield* send("music_assistant.play_media", playing);
    } else {
      const notPlayable = targets.filter(
        (player) => input.announce === true && !player.canAnnounce
      );
      if (notPlayable.length > 0) {
        return yield* new Refused({
          reason: `${notPlayable.map((p) => p.entity).join(", ")} cannot announce`,
        });
      }
      const playing: Types.Mutable<typeof PlayerPlay.Type> = {
        media_content_id: input.media,
        media_content_type: type,
      };
      if (input.announce === true) {
        playing.announce = true;
        if (input.volume !== undefined) {
          playing.extra = { volume: Math.round(input.volume * 100) };
        }
      } else if (input.enqueue !== undefined) {
        playing.enqueue = input.enqueue;
      }
      yield* send("media_player.play_media", playing);
    }
    return {
      players: yield* afterActing(readPlayers(input.players)),
      via: viaAssistant
        ? ("music_assistant" as const)
        : ("media_player" as const),
    };
  })
);

type Command = (typeof control.input.Type)["command"];

type ControlValue = (typeof control.input.Type)["value"];

interface Control {
  readonly service: string;
  readonly data: Record<string, Schema.Json>;
}

/** A command that takes no value. */
const plain =
  (service: string, data: Record<string, Schema.Json> = {}) =>
  (): Effect.Effect<Control, Refused> =>
    Effect.succeed({ data, service });

/** A command whose value must pass `read`; `kind` says what it takes when it does not. */
const valued =
  <A>(
    command: Command,
    kind: string,
    read: (value: ControlValue) => A | undefined,
    build: (value: A) => Control
  ) =>
  (value: ControlValue): Effect.Effect<Control, Refused> => {
    const ok = read(value);
    return ok === undefined
      ? Effect.fail(new Refused({ reason: `${command} takes value: ${kind}` }))
      : Effect.succeed(build(ok));
  };

const fraction = (value: ControlValue) =>
  isNumber(value) && value >= 0 && value <= 1 ? value : undefined;
const seconds = (value: ControlValue) =>
  isNumber(value) && value >= 0 ? value : undefined;
const flag = (value: ControlValue) => (isFlag(value) ? value : undefined);
const repeatMode = (value: ControlValue) =>
  value === "off" || value === "one" || value === "all" ? value : undefined;
/** Whether a control's value is the list of players it takes (join). */
const isPlayerList = (
  value: ControlValue
): value is Extract<ControlValue, readonly string[]> => Array.isArray(value);

const playersList = (value: ControlValue) =>
  isPlayerList(value) && value.length > 0 ? [...value] : undefined;

// Every command, and the media_player action and data it becomes.
const CONTROLS: Record<
  Command,
  (value: ControlValue) => Effect.Effect<Control, Refused>
> = {
  join: valued(
    "join",
    "a list of media_player entities",
    playersList,
    (group) => ({
      data: { group_members: group },
      service: "join",
    })
  ),
  mute: plain("volume_mute", { is_volume_muted: true }),
  next: plain("media_next_track"),
  pause: plain("media_pause"),
  play: plain("media_play"),
  previous: plain("media_previous_track"),
  repeat: valued("repeat", "off, one or all", repeatMode, (repeat) => ({
    data: { repeat },
    service: "repeat_set",
  })),
  seek: valued("seek", "seconds", seconds, (position) => ({
    data: { seek_position: position },
    service: "media_seek",
  })),
  shuffle: valued("shuffle", "true or false", flag, (shuffle) => ({
    data: { shuffle },
    service: "shuffle_set",
  })),
  stop: plain("media_stop"),
  toggle: plain("media_play_pause"),
  unjoin: plain("unjoin"),
  unmute: plain("volume_mute", { is_volume_muted: false }),
  volume: valued("volume", "a number from 0 to 1", fraction, (level) => ({
    data: { volume_level: level },
    service: "volume_set",
  })),
};

const controlData = (command: Command, value: ControlValue) =>
  CONTROLS[command](value);

export const controlLive = implement(
  control,
  ({ command, players: entities, value }) =>
    Effect.gen(function* controlPlayers() {
      const log = yield* EvlogLogger;
      log.set({ home: { command, players: entities.length } });
      yield* requirePlayers(entities);
      const asked = yield* controlData(command, value);
      // The players a join adds, in their backend's ids: a group lives on one backend.
      const joining =
        command === "join" && isPlayerList(value) ? [...value] : [];
      yield* refuseWithheld(joining);
      const leader = split(entities[0] ?? "").backend;
      if (joining.some((id) => split(id).backend !== leader)) {
        return yield* new Refused({
          reason: "players of different backends cannot be grouped",
        });
      }
      const { service } = asked;
      const data =
        command === "join"
          ? { group_members: joining.map((id) => split(id).local) }
          : asked.data;
      // Joining acts on the first player, the group's leader; everything else on each player.
      const target = {
        entities: command === "join" ? entities.slice(0, 1) : [...entities],
      };
      const action = `media_player.${service}`;
      // Joining reaches the players it adds as much as the leader.
      const reached = yield* guardSensitive(
        action,
        { entities: [...entities, ...joining] },
        undefined,
        data
      );
      // Entities named are sent as named: the leader, with the players it adds in its data.
      yield* runAction({ action, data, target }, reached);
      return {
        players: yield* afterActing(readPlayers([...entities, ...joining])),
      };
    })
);

/** The backend a search goes to: the named player's, else the only one. */
const searchBackend = (player: string | undefined) =>
  Effect.gen(function* which() {
    if (player !== undefined) {
      yield* refuseWithheld([player]);
      return yield* backendOf(player, "entity");
    }
    const known = yield* usable;
    const [only, ...more] = known;
    if (only === undefined || more.length > 0) {
      return yield* new Refused({
        reason: "name a player to search what it can play",
      });
    }
    return { backend: only, local: undefined };
  });

export const searchLive = implement(
  search,
  ({ cursor, limit, player, query, type }) =>
    Effect.gen(function* searchMedia() {
      const { backend, local } = yield* searchBackend(player);
      const asked: InputOf<"search"> = { query };
      setWhenPresent(asked, "cursor", cursor);
      setWhenPresent(asked, "limit", limit);
      setWhenPresent(asked, "player", local);
      setWhenPresent(asked, "type", type);
      const { next_cursor, results } = yield* ask(backend, (home) =>
        call(home.search, asked)
      );
      const log = yield* EvlogLogger;
      log.set({ home: { backend, results: results.length } });
      return { next_cursor, results };
    })
);

export const browseLive = implement(browse, ({ player, ...level }) =>
  Effect.gen(function* browseMedia() {
    const { backend, local } = yield* backendOf(player, "entity");
    yield* requirePlayers([player]);
    // The rest of the input carries only the fields the caller gave.
    const answer = yield* ask(backend, (home) =>
      call(home.browse, { ...level, player: local })
    );
    const log = yield* EvlogLogger;
    log.set({ home: { children: answer.children.length } });
    return {
      ...answer,
      title: answer.title === local ? join(backend, local) : answer.title,
    };
  })
);
