// Carries out a change somebody clicked on a page of iii's console, without an approval of its own: the
// click is the person's word. So it is held to come from there. The code that does it is the one the
// function that asks runs after its approval; what is here is who may call, which fields a change takes,
// and the one line that is kept of it.
import { Effect, Predicate, Schema } from "effect";
import { callerIs, CurrentInvocation, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { ChangeRefused } from "./click.ts";
import type { ClicksChange } from "./click.ts";
import type { Clicks, Made } from "./clicks.ts";
import type { Action } from "./format.ts";

type Given = Readonly<Record<string, Schema.Json>>;

const invalid = (said: string) => new ChangeRefused({ code: "invalid", said });

/** How the console names each of its tabs to the engine. */
const TAB = /^browser:./u;

/**
 * Whether the engine says that a page of the console made this very call. Not the worker itself, no
 * observer's delivery, and no call with metadata: a page sends none, and a chat's call is told by it
 * (`__harness_session`, `__approval_session`), so any at all is refused rather than a list of names.
 * While the engine does not say who called, `serve` has failed the call before this.
 */
const isFromPage = Effect.gen(function* checkPage() {
  const invocation = yield* CurrentInvocation;
  if (invocation === undefined || invocation.observer !== undefined) {
    return false;
  }
  const { metadata } = invocation;
  const isBare =
    metadata === undefined ||
    metadata === null ||
    (Predicate.isObject(metadata) && Object.keys(metadata).length === 0);
  return isBare && (yield* callerIs((worker) => TAB.test(worker)));
});

/** A function's own contract, by which an input is read and an answer written. */
interface Spec<I, O> {
  readonly json: {
    readonly input: Schema.Codec<I, unknown>;
    readonly output: Schema.Codec<O, unknown>;
  };
}

/** The fields as the function's contract reads them, or why it does not take them. */
export const readBy = <I>(spec: Pick<Spec<I, unknown>, "json">, given: Given) =>
  Schema.decodeUnknownEffect(spec.json.input)(given).pipe(
    Effect.mapError(({ message }) => invalid(message))
  );

/** One change: the function it stands for, what that does once nobody has to be asked, and its fields. */
interface Change<I, O, E, R, E2, R2, E3, R3> {
  readonly act: (input: I) => Effect.Effect<NoInfer<O>, E, R>;
  /** Fields of the click alone, which `first` reads and the function never sees. */
  readonly beside?: readonly string[];
  /** Adds what the page cannot know. It reads the fields by the contract itself before it asks anybody. */
  readonly fill?: (given: Given) => Effect.Effect<Given, E2, R2>;
  /** Looks before the change whether it is still what the page showed, once the contract read the fields. */
  readonly first?: (input: I, given: Given) => Effect.Effect<void, E3, R3>;
  /** Fields that must have exactly this value, such as the state for closing. */
  readonly is?: Given;
  /** Fields the function itself can do without, and a click cannot: the commit that was shown. */
  readonly must?: readonly string[];
  readonly spec: Spec<I, O>;
  /** Every field it takes for this change, the fixed ones among them. */
  readonly takes: readonly string[];
}

/**
 * In `fixed`, the state the item was shown in, such as opened. A small change is made only while it is
 * still in that one.
 */
export const SHOWN_STATE = "state_shown";

/** What `clicked` does along the way of a change. */
export interface Steps<E = never, R = never> {
  /** The last thing before the change is made: what a small one is held to, and that it is written down. */
  readonly begin: (given: Given) => Effect.Effect<void, E, R>;
  /** Puts on the call's one line where the change is made, once its fields were read by the contract. */
  readonly keep: (given: Given) => Effect.Effect<void>;
}

const asObject = Schema.decodeUnknownEffect(Schema.JsonObject);

/** The change as something to run with the fields of a click. */
export const change =
  <I, O, E, R, E2 = never, R2 = never, E3 = never, R3 = never>({
    act,
    beside = [],
    fill,
    first,
    is = {},
    must = [],
    spec,
    takes,
  }: Change<I, O, E, R, E2, R2, E3, R3>) =>
  <E4, R4>(
    given: Given,
    { begin, keep }: Steps<E4, R4>
  ): Effect.Effect<Given, ChangeRefused | E | E2 | E3 | E4, R | R2 | R3 | R4> =>
    Effect.gen(function* runChange() {
      const aside = new Set([SHOWN_STATE, ...beside]);
      const other = Object.keys(given).find(
        (field) => !takes.includes(field) && !aside.has(field)
      );
      if (other !== undefined) {
        return yield* invalid(
          `This change takes no field ${JSON.stringify(other.slice(0, 40))}.`
        );
      }
      const wrong = Object.keys(is).find((field) => given[field] !== is[field]);
      if (wrong !== undefined) {
        return yield* invalid(`This change needs its own ${wrong}.`);
      }
      const missing = must.find((field) => given[field] === undefined);
      if (missing !== undefined) {
        return yield* invalid(
          `This change needs ${missing}, as it was shown on the page.`
        );
      }
      const own = Object.fromEntries(
        Object.entries(given).filter(([field]) => !aside.has(field))
      );
      const input = yield* readBy(
        spec,
        fill === undefined ? own : yield* fill(own)
      );
      yield* keep(own);
      if (first !== undefined) {
        yield* first(input, given);
      }
      yield* begin(given);
      const answer = yield* act(input);
      // It is done by now: an answer that can't be written is no refusal.
      return yield* Schema.encodeEffect(spec.json.output)(answer).pipe(
        Effect.flatMap(asObject),
        Effect.orDie
      );
    });

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

/** The fields of a click as one input: what was fixed counts, whatever was filled in beside it. */
export const fieldsOf = ({
  do: _do,
  fixed,
  [ENGINES]: _caller,
  ...typed
}: Given & { readonly fixed: Given }) => ({ ...typed, ...fixed });

/** The fields that may stay of a call, each by the form it has to have: an id, a path or a host, never words. */
type Kept = Readonly<Record<string, RegExp>>;
const plainly = (given: Given, names: Kept) =>
  Object.fromEntries(
    Object.entries(names).flatMap(([name, form]) => {
      const value = given[name];
      return (Predicate.isNumber(value) || Predicate.isString(value)) &&
        form.test(String(value))
        ? [[name, value] as const]
        : [];
    })
  );

const CODE = /^[A-Za-z_]{1,40}$/u;
interface Tagged {
  readonly _tag: string;
}
/** A failure by its name and its own code or status, never by its words. */
const codeOf = (failure: Tagged) => {
  const { _tag: failed } = failure;
  const code = Predicate.hasProperty(failure, "code")
    ? failure.code
    : undefined;
  const status = Predicate.hasProperty(failure, "status")
    ? failure.status
    : undefined;
  return {
    ...(Predicate.isString(code) && CODE.test(code) && { code }),
    ...(Predicate.isNumber(status) && { status }),
    failed,
  };
};

const needsApproval = (said: string) =>
  new ChangeRefused({ code: "needs_approval", said });

/** Why a change is not made by a click alone, for a worker's own checks of a small one. */
export const notSmall = (why: string) =>
  needsApproval(
    `${why} So a click is not enough for it: do it at the service itself, or ask an agent in a chat, which asks for your approval. Nothing was changed.`
  );

/**
 * Runs a click: only from a page, only while the setting is on, and with `small` only a change that
 * `isSmall` names and `check` lets through. Each is written down before it is made. What stays of it in the
 * log is `change` on the wide event: which one, how it failed, and the ids in `names` once the function's
 * contract read them, since before that they are whatever somebody sent. No text is ever on it, nor in
 * what is written down.
 */
export const clicked = <E extends Tagged, R, R2, E3 extends Tagged, R3, R4>(
  { fixed, ...rest }: Given & { readonly do: string; readonly fixed: Given },
  {
    change: changes,
    check,
    clicks,
    isSmall,
    item,
    names,
    run,
  }: {
    /** The setting console_changes. */
    readonly change: Effect.Effect<ClicksChange, never, R2>;
    /** Held to right before a small change: that it starts nothing, and the item is as it was shown. */
    readonly check: (given: Given, does: string) => Effect.Effect<void, E3, R3>;
    readonly clicks: Clicks;
    /** The small changes, by their exact names. */
    readonly isSmall: (does: string) => boolean;
    /** What names the item in the record, as far as it is known. */
    readonly item: (
      given: Given,
      does: string
    ) => Effect.Effect<Omit<Made, "do" | "isSmall">, never, R4>;
    readonly names: Kept;
    readonly run: (
      given: Given,
      steps: Steps<ChangeRefused | E3, IIIWorker | R3 | R4>
    ) => Effect.Effect<Given, E, R>;
  }
) =>
  Effect.gen(function* runClick() {
    const log = yield* EvlogLogger;
    const given = fieldsOf({ ...rest, fixed });
    log.set({ change: { do: rest.do } });
    return yield* Effect.gen(function* checked() {
      if (!(yield* isFromPage)) {
        return yield* new ChangeRefused({
          code: "forbidden",
          said: "Only a page of iii's console may call this, on a person's click. Nothing was changed.",
        });
      }
      const may = yield* changes;
      if (may === "off") {
        return yield* new ChangeRefused({
          code: "unsupported",
          said: "Changes from the console are turned off in this worker's settings (console_changes). Nothing was changed.",
        });
      }
      const small = isSmall(rest.do);
      if (may === "small" && !small) {
        return yield* notSmall("This is none of the small changes.");
      }
      let made = 0;
      const steps: Steps<ChangeRefused | E3, IIIWorker | R3 | R4> = {
        begin: (read) =>
          Effect.gen(function* beginChange() {
            const isHeld = may === "small";
            const named = yield* item(read, rest.do);
            if (isHeld) {
              yield* check(read, rest.do);
            }
            made = yield* clicks.begin({
              ...named,
              do: rest.do,
              isSmall: isHeld,
            });
          }),
        keep: (read) =>
          Effect.sync(() => {
            log.set({ change: plainly(read, names) });
          }),
      };
      const ended = (became: "done" | "failed") =>
        Effect.suspend(() =>
          made === 0 ? Effect.void : clicks.end(made, became)
        );
      const answer = yield* run(given, steps).pipe(
        Effect.tapCause(() => ended("failed"))
      );
      yield* ended("done");
      return { ...answer, do: rest.do };
    }).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({ change: codeOf(failure) });
        })
      )
    );
  });

interface Said {
  readonly can?: readonly Action[] | undefined;
  readonly replies?: readonly Said[] | undefined;
}

/** What is offered in an entry of the conversation and in the answers to it, each passed through `to`. */
export const offeredIn = <S extends Said>(
  said: S,
  to: (action: Action) => Action
): S => ({
  ...said,
  ...(said.can !== undefined && { can: said.can.map(to) }),
  ...(said.replies !== undefined && {
    replies: said.replies.map((reply) => offeredIn(reply, to)),
  }),
});

/** Every action of an item and its conversation, each passed through `to`. */
export const offered = <
  A extends {
    readonly can: readonly Action[];
    readonly talk: readonly Said[];
  },
>(
  answer: A,
  to: (action: Action) => Action
): A => ({
  ...answer,
  can: answer.can.map(to),
  talk: answer.talk.map((said) => offeredIn(said, to)),
});

/** An action that needs an approval, offered as a click instead; any other stays as it is. */
export const asClick = (
  action: Action,
  click: {
    readonly do: string;
    readonly functionId: string;
    readonly asks: boolean;
    /** What was shown beside it and is looked at again before the change: part of what is fixed. */
    readonly shown?: Given;
  }
): Action => {
  const { blocked, input, ...rest } = action;
  if (blocked?.name !== "needs_approval") {
    return action;
  }
  return {
    ...rest,
    asks: action.asks || click.asks,
    function_id: click.functionId,
    input: {
      do: click.do,
      fixed: { ...input, ...click.shown },
      // The page looks here for which way a thread went, to say what became of it. `fixed` counts.
      ...(Predicate.isBoolean(input.resolve) && { resolve: input.resolve }),
    },
  };
};
