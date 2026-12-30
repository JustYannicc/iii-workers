// Functions that run only from a chat a person started: writing to another chat, starting a helper,
// setting a timer. What a mail, a page or a workflow started may not do them, and neither may a
// person's own chat in a turn that something from outside began. The guard takes where a call comes
// from (`harness` and `by_person` in the hook's input) from the harness's own call: what it leaves
// out, or says in any other form, counts as no.
import { Option, Schema } from "effect";

/** Where a call comes from, as the harness said it. */
export interface Origin {
  readonly harness: string | undefined;
  /** A person started the chat. */
  readonly chat: boolean;
  /**
   * Everything that started this turn or joined it goes back to a person without a break: their own
   * message, or a timer, a helper's report or another chat's message out of such a turn.
   */
  readonly turn: boolean;
}

/** A call nobody said anything about: a caller other than the harness, or an older harness. */
export const UNSAID: Origin = { chat: false, harness: undefined, turn: false };

/** The harness's `by_person`: each field by itself, so one it writes otherwise takes nothing from the other. */
const ByPerson = Schema.Struct({
  chat: Schema.optionalKey(Schema.Json),
  turn: Schema.optionalKey(Schema.Json),
});
const readByPerson = Schema.decodeUnknownOption(ByPerson);
const readHarness = Schema.decodeUnknownOption(Schema.String);

/** Only the harness's own two fields, and only `true` as yes. */
export const originOf = (
  harness: Schema.Json | undefined,
  byPerson: Schema.Json | undefined
): Origin => {
  const said = Option.getOrElse(readByPerson(byPerson), () => ({
    chat: undefined,
    turn: undefined,
  }));
  return {
    chat: said.chat === true,
    harness: Option.getOrUndefined(readHarness(harness)),
    turn: said.turn === true,
  };
};

/** The settings that name such functions, by exact id or `namespace/id`. */
export interface PersonChats {
  /** Open in a chat a person started, whatever started the turn. */
  readonly personChats: readonly string[];
  /** Open there only in a turn that goes back to a person too. */
  readonly personTurns: readonly string[];
  /** The harnesses whose chats count. With none, no chat does. */
  readonly personHarnesses: readonly string[];
  /** Of the functions above, those for which the chats of every harness count. */
  readonly personAnyHarness: readonly string[];
}

/** What a function of these lists asks of a call. */
export interface Needs {
  readonly turn: boolean;
  readonly anyHarness: boolean;
}

/**
 * What runs a chat of iii's own. Who opened it is known of new chats only, and a turn that one of its
 * own timers starts goes back to a person without saying so of the chat. So there a function that is
 * open in every harness and needs the turn goes by the turn alone.
 */
const IIIS_OWN = "iii";

/** What a call of such a function lacks, or undefined when it may run. */
export const lacking = (
  { personHarnesses }: PersonChats,
  needs: Needs,
  { chat, harness, turn }: Origin
): "chat" | "turn" | undefined => {
  if (
    harness === undefined ||
    !(needs.anyHarness || personHarnesses.includes(harness))
  ) {
    return "chat";
  }
  const turnIsEnough = needs.anyHarness && needs.turn && harness === IIIS_OWN;
  if (!(chat || turnIsEnough)) {
    return "chat";
  }
  return needs.turn && !turn ? "turn" : undefined;
};
