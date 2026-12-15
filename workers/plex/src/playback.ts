// Players and playback through the person's server: Plex's apps send a player's commands to the
// server with the player named in X-Plex-Target-Client-Identifier, which Plex also takes as a
// query parameter, so no header of connect's is needed. Recordings from the DVR schedule. And the
// functions that refuse, each naming the route it needs.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";
import { NotOffered } from "watching/backend";

import {
  castItem,
  controlPlayback,
  describeShare,
  seekPlayback,
  download,
  listPlayers,
  listRecordings,
  liveTvGuide,
  scheduleRecording,
  shareLibrary,
} from "./playback.contracts.ts";
import { container } from "./plex.ts";
import { server, toServer } from "./server.ts";

const who = (account: string | undefined) =>
  account === undefined ? {} : { account };
const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ plex: fields });
  });

const Clients = container({
  Server: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        machineIdentifier: Schema.String,
        name: Schema.String,
        product: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

export const listPlayersLive = implement(listPlayers, ({ account }) =>
  Effect.gen(function* players() {
    const answer = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/clients",
    }).pipe(server.as(Clients));
    const found = (answer.MediaContainer.Server ?? []).map(
      ({ machineIdentifier, name, product }) => ({
        id: machineIdentifier,
        name,
        ...(product === undefined ? {} : { product }),
      })
    );
    yield* note({ players: found.length });
    return { players: found };
  })
);

// Plex numbers a controller's commands, and a player ignores one it has already seen: start from
// the clock so a restart of the worker does not reuse numbers.
let commandId = Math.floor(Date.now() / 1000);
const target = (player: string) => {
  commandId += 1;
  return {
    "X-Plex-Target-Client-Identifier": player,
    commandID: commandId,
    type: "video",
  };
};

const COMMANDS = {
  pause: "pause",
  play: "play",
  "skip-next": "skipNext",
  "skip-previous": "skipPrevious",
  stop: "stop",
} as const;

export const controlPlaybackLive = implement(
  controlPlayback,
  ({ account, action, player }) =>
    Effect.gen(function* control() {
      yield* note({ action, player });
      yield* toServer({
        ...who(account),
        method: "GET",
        path: `/player/playback/${COMMANDS[action]}`,
        query: target(player),
      });
      return {};
    })
);

export const seekPlaybackLive = implement(
  seekPlayback,
  ({ account, player, position_seconds }) =>
    Effect.gen(function* seek() {
      yield* note({ player, position_seconds });
      yield* toServer({
        ...who(account),
        method: "GET",
        path: "/player/playback/seekTo",
        query: { ...target(player), offset: position_seconds * 1000 },
      });
      return {};
    })
);

/** A refusal naming what this worker does not do, why, and the route it needs. */
const notOffered = (capability: string, reason: string, route: string) =>
  new NotOffered({ capability, reason, route, service: "plex" });

const refuse = (capability: string, reason: string, route: string) =>
  Effect.gen(function* refusingHere() {
    yield* note({ refused: capability });
    return yield* new NotOffered({
      capability,
      reason,
      route,
      service: "plex",
    });
  });

export const castItemLive = implement(
  castItem,
  refusing(
    castItem,
    () =>
      notOffered(
        "playing an item on a player",
        "a player fetches what it is told to play from the server with a token handed to it in the command, and this worker never holds the token.",
        "connect sending the command with the account's token filled in where the command names it, or a play queue on a player signed in to the same account"
      ),
    () => Effect.succeed({ plex: { refused: "playing an item on a player" } })
  )
);

const Subscriptions = container({
  MediaSubscription: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        title: Schema.optionalKey(Schema.String),
        type: Schema.optionalKey(Schema.Finite),
      })
    )
  ),
});

const KINDS: Record<number, string> = { 1: "film", 2: "show", 4: "airing" };

export const listRecordingsLive = implement(listRecordings, ({ account }) =>
  Effect.gen(function* recordings() {
    const answer = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/media/subscriptions",
    }).pipe(server.as(Subscriptions));
    const found = (answer.MediaContainer.MediaSubscription ?? []).map(
      ({ key, title, type }) => ({
        id: key,
        kind: KINDS[type ?? 0] ?? "other",
        title: title ?? key,
      })
    );
    yield* note({ recordings: found.length });
    return { recordings: found };
  })
);

export const downloadLive = implement(
  download,
  refusing(
    download,
    () =>
      notOffered(
        "downloading an item's file",
        "a film is gigabytes, and connect hands on at most most_answer_megabytes per answer.",
        "the item's part streamed by connect into iii's storage worker, which connect does not do"
      ),
    () => Effect.succeed({ plex: { refused: "downloading an item's file" } })
  )
);

export const liveTvGuideLive = implement(liveTvGuide, () =>
  refuse(
    "the live TV guide",
    "Plex's API has it for a tuner on the server; this worker does not call it.",
    "the server's /livetv/dvrs and each DVR's guide provider's /grid endpoints, through connect like every other call here"
  )
);

export const scheduleRecordingLive = implement(
  scheduleRecording,
  refusing(
    scheduleRecording,
    () =>
      notOffered(
        "scheduling a recording",
        "the server's DVR schedule takes a recording template, which this worker does not write.",
        "the server's /media/subscriptions endpoints with a recording template, through connect"
      ),
    () => Effect.succeed({ plex: { refused: "scheduling a recording" } })
  )
);

// Sharing gives another person access in the person's name, and nothing serves its route: it
// refuses at once, before anything is asked of approval-gate, so no allow is spent.
export const shareLibraryLive = implement(
  shareLibrary,
  refusing(
    shareLibrary,
    () =>
      new NotOffered({
        capability: "sharing libraries with another person",
        reason:
          "sharing is done at plex.tv, whose sharing API is not on an origin this worker's plex-tv account reaches.",
        route:
          "connect letting the plex-tv account reach plex.tv's shared servers API as well as its watchlist host",
        service: "plex",
      }),
    () =>
      Effect.succeed({
        plex: { refused: "sharing libraries with another person" },
      })
  )
);

/** What the person approving a share would read: which libraries, with whom, from which account. */
export const describeShareLive = implementDescription(
  describeShare,
  ({ account, libraries, with: person }: typeof shareLibrary.input.Type) =>
    `Share ${libraries.map((title) => `"${title}"`).join(", ")} on your Plex server with ${person}, ${account === undefined ? "from the default account" : `from the ${account} account`}`
);

export const playbackLive = [
  listPlayersLive,
  controlPlaybackLive,
  seekPlaybackLive,
  castItemLive,
  listRecordingsLive,
  downloadLive,
  liveTvGuideLive,
  scheduleRecordingLive,
  shareLibraryLive,
  describeShareLive,
] as const;
