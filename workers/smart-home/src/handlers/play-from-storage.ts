// A stored file played on media players without a person each time. It runs only on the guard's
// continue by the rule plays-from-own-storage, which names the players and the buckets a person
// allows; anything else is refused. That rule stands in for one judgement only, that an address
// on a player needs a person: the players are judged as smart-home::media::play judges them, the
// floor included. home signs the link itself, so no caller hands a player an address.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, GuardVerdict, implement } from "iii-effect";
import type { GuardDecision } from "iii-effect";

import { NotAllowed, Refused } from "../contracts/errors.ts";
import { playFromStorage, PLAYS_FROM_OWN_STORAGE } from "../contracts/media.ts";
import type { Judged } from "../sensitive.ts";
import { settings } from "../settings.ts";
import { signedForPlayer } from "../storage.ts";
import { afterStep, guardSensitive, judgedAgain, runAction } from "./home.ts";
import { requirePlayers } from "./media.ts";

const PLAY_MEDIA = "media_player.play_media";
const VOLUME_SET = "media_player.volume_set";

// What the play sends with media_player.play_media, the link aside.
const StoredPlay = Schema.Struct({
  announce: Schema.optionalKey(Schema.Boolean),
  enqueue: Schema.optionalKey(Schema.String),
  extra: Schema.optionalKey(Schema.Struct({ volume: Schema.Finite })),
  media_content_type: Schema.String,
});

/** Where a person allows it, as the refusal says. */
const SETTING =
  "the rules' settings, rules.plays-from-own-storage: its players and buckets";

/** Why the guard's verdict is not the one rule's continue, naming no input. */
const notAllowedBy = (verdict: GuardDecision | undefined) => {
  if (verdict === undefined) {
    return "the rules were not asked about this call";
  }
  if (verdict.decision !== "continue") {
    return `the rules answered ${verdict.decision}`;
  }
  return verdict.rule === undefined
    ? "it would have gone ahead by a default, not by a rule"
    : `it would have gone ahead by the rule ${verdict.rule}`;
};

const ANOTHER_PLAYER =
  "The group or action reaches another player. Check the group and name every intended player.";

const reachesAnother = (
  named: ReadonlySet<string>,
  reached: readonly Judged[]
) => reached.some(({ id, kind }) => kind === "media_player" && !named.has(id));

/** Plays once the volume is set, judged again without the link, as before. */
const playAfterVolume = (
  named: ReadonlySet<string>,
  stored: Parameters<typeof runAction>[0] & {
    readonly target: { readonly entities: readonly string[] };
  },
  judged: Readonly<Record<string, Schema.Json>>
) =>
  Effect.gen(function* afterVolume() {
    const ran = "the volume is set";
    const again = yield* judgedAgain(ran, PLAY_MEDIA, stored.target, judged);
    if (reachesAnother(named, again)) {
      return yield* Effect.fail(
        afterStep(ran)(new Refused({ reason: ANOTHER_PLAYER }))
      );
    }
    return yield* runAction(stored, again).pipe(
      Effect.mapError(afterStep(ran))
    );
  });

export const playFromStorageLive = implement(playFromStorage, (input) =>
  Effect.gen(function* playStored() {
    const log = yield* EvlogLogger;
    const verdict = yield* GuardVerdict;
    const type = input.type ?? "music";
    const announce = input.announce === true;
    // Kinds and counts only: never the bucket, the key or the link.
    log.set({
      home: {
        announce,
        allowedBy: verdict?.rule ?? null,
        players: input.players.length,
      },
    });
    if (
      verdict?.decision !== "continue" ||
      verdict.rule !== PLAYS_FROM_OWN_STORAGE
    ) {
      return yield* new NotAllowed({
        reason: notAllowedBy(verdict),
        rule: PLAYS_FROM_OWN_STORAGE,
        setting: SETTING,
      });
    }
    const targets = yield* requirePlayers(input.players);
    const cannot = targets.filter((player) => announce && !player.canAnnounce);
    if (cannot.length > 0) {
      return yield* new Refused({
        reason: `${cannot.map((player) => player.entity).join(", ")} cannot announce`,
      });
    }
    const target = { entities: [...input.players] };
    const playing: Types.Mutable<typeof StoredPlay.Type> = {
      media_content_type: type,
    };
    if (announce) {
      playing.announce = true;
      if (input.volume !== undefined) {
        playing.extra = { volume: Math.round(input.volume * 100) };
      }
    } else if (input.enqueue !== undefined) {
      playing.enqueue = input.enqueue;
    }
    // Everything is judged before anything runs or a link exists. The play is judged on all it
    // sends but the link: the rule decided that, and only that.
    const reachedPlay = yield* guardSensitive(
      PLAY_MEDIA,
      target,
      undefined,
      playing
    );
    const volume =
      input.volume !== undefined && !announce
        ? { volume_level: input.volume }
        : undefined;
    const reachedVolume =
      volume === undefined
        ? undefined
        : yield* guardSensitive(VOLUME_SET, target, undefined, volume);
    // A backend can report different members in player state and in each action's reach.
    // Never add one to the target: the rule judged only the players in the request.
    const named = new Set(input.players);
    if (
      targets.some((player) => player.group.some((id) => !named.has(id))) ||
      reachesAnother(named, [...reachedPlay, ...(reachedVolume ?? [])])
    ) {
      return yield* new Refused({ reason: ANOTHER_PLAYER });
    }
    const { media } = yield* settings.get;
    const { url } = yield* signedForPlayer({
      bucket: input.bucket,
      key: input.key,
      minutes: media.storedLinkMinutes,
    });
    log.set({ home: { linkMinutes: media.storedLinkMinutes } });
    if (volume !== undefined && reachedVolume !== undefined) {
      yield* runAction(
        { action: VOLUME_SET, data: volume, target },
        reachedVolume
      );
    }
    const stored = {
      action: PLAY_MEDIA,
      data: { ...playing, media_content_id: url },
      target,
    };
    yield* volume === undefined
      ? runAction(stored, reachedPlay)
      : playAfterVolume(named, stored, playing);
    return {
      linkMinutes: media.storedLinkMinutes,
      // Player state can echo the signed link in contentId or other metadata.
      players: input.players,
    };
  })
);
