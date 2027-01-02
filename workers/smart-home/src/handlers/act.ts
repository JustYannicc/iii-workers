// Acting on the home: actions, scenes, automations.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";
import { REFUSED } from "person-approval/line";

import {
  activateScene,
  callAction,
  askAction,
  callSensitive,
  describeSensitive,
  enableAutomation,
  listAutomations,
  listScenes,
  runAutomation,
  quotedCall,
} from "../contracts/act.ts";
import { NotFound, Refused } from "../contracts/errors.ts";
import type { State } from "../contracts/shapes.ts";
import { refuseRestore } from "../machine-actions.ts";
import { countsOf, kindOfId, setWhenPresent, text } from "../model.ts";
import { firstLine } from "../question.ts";
import {
  keptCall,
  offerCall,
  refuseOtherReach,
  store,
  TOTAL,
} from "../quotes.ts";
import { pageOf } from "../router.ts";
import { refuseWithheld } from "../withheld.ts";
import { approvalWords } from "./approval-words.ts";
import {
  appliedOf,
  askedTargetOf,
  reachApplied,
  refuseMixedBackends,
  refuseTargetsInData,
} from "./asked.ts";
import {
  afterActing,
  everyState,
  guardSensitive,
  judge,
  judgedTargetOf,
  reachOf,
  runAction,
  stateById,
  statesById,
} from "./home.ts";

type ActionInput = typeof callAction.input.Type;

const kindOf = (action: string) => action.slice(0, action.indexOf("."));

/** The states of what an action reached, of its own kind unless it acts on any. */
const readBack = (
  action: string,
  reached: readonly { id: string; kind: string }[]
) => {
  const kind = kindOf(action);
  const ids = reached.flatMap((entity) =>
    kind === "homeassistant" || entity.kind === kind ? [entity.id] : []
  );
  return ids.length === 0 ? Effect.succeed<State[]>([]) : statesById(ids);
};

const logAction = (input: ActionInput, sensitive: boolean) =>
  Effect.gen(function* log() {
    const logger = yield* EvlogLogger;
    // The action's kind and how many of what it targets: never an id, never the data (it may
    // hold a door code).
    logger.set({
      home: {
        action: kindOfId(input.action),
        sensitive,
        targets: countsOf(input.target),
      },
    });
  });

export const callActionLive = implement(callAction, (input) =>
  Effect.gen(function* call() {
    yield* logAction(input, false);
    yield* refuseRestore(input.action);
    yield* refuseTargetsInData(input);
    yield* refuseMixedBackends(input);
    yield* refuseWithheld(input.target?.entities ?? []);
    const reached = yield* guardSensitive(
      input.action,
      input.target,
      input.backend,
      input.data
    );
    const response = yield* runAction(input, reached);
    return {
      changed: yield* afterActing(readBack(input.action, reached)),
      response,
    };
  })
);

// A code (a lock's, an alarm's) goes into no quote and no approval record: the backend keeps it.
const CODE_KEY = /^(?:code|pin|passcode|password)$|_(?:code|pin)$/iu;

/** Refuses a call that carries a code: the quote and the gate's record would keep it. */
const refuseCodes = (input: ActionInput) =>
  Object.keys(input.data ?? {}).some((key) => CODE_KEY.test(key))
    ? Effect.fail(
        new Refused({
          reason:
            "a code is never kept in a quote or a person's approval: set the default code of the lock or alarm in its backend (in Home Assistant, the entity's settings) and ask without it",
        })
      )
    : Effect.void;

export const askActionLive = implement(askAction, (input) =>
  Effect.gen(function* ask() {
    yield* logAction(input, true);
    yield* refuseRestore(input.action);
    yield* refuseCodes(input);
    const askedOf = yield* askedTargetOf(input);
    const applied = yield* appliedOf(input);
    yield* refuseWithheld(input.target?.entities ?? []);
    // Whether it needs a person or not, the quote says what would run; nothing runs here.
    const judged = yield* judge(
      input.action,
      askedOf,
      input.backend,
      input.data
    );
    const { matched } = judged;
    const reached = [...judged.reached, ...(yield* reachApplied(applied))];
    // The quote keeps the call as asked, with an area or a device as the entities judged in it
    // now: what the person allows is what runs. The words say it as the caller asked, and what is there.
    const kept = { ...input };
    const target = judgedTargetOf(input.target, reached);
    // Only a room or a device is looked up: an empty target of the caller's own names nothing.
    if (target !== input.target && target?.entities?.length === 0) {
      return yield* new Refused({
        reason: "nothing there takes this action, so there is nothing to ask",
      });
    }
    setWhenPresent(kept, "target", target);
    const shown = { ...input };
    setWhenPresent(shown, "target", askedOf);
    const { expires, quote, words } = yield* offerCall(
      callSensitive,
      kept,
      yield* approvalWords(shown, reached, applied),
      reached
    );
    return { expires, matched, quote, words };
  })
);

export const callSensitiveLive = implement(callSensitive, ({ quote, words }) =>
  Effect.gen(function* call() {
    // Only on a person's allow of exactly this quote and these words, in approval-gate; the
    // quote then shows the same words and is used up once.
    const spent = yield* store.spend(
      callSensitive,
      { quote, total: TOTAL },
      { words }
    );
    const quoted = yield* keptCall(spent.kept);
    const logger = yield* EvlogLogger;
    logger.set({
      home: {
        action: kindOfId(quoted.action),
        quote,
        targets: countsOf(quoted.target),
      },
    });
    // A quote kept before restoring was refused may still be waiting.
    yield* refuseRestore(quoted.action);
    const answers = yield* reachOf(
      quoted.action,
      yield* askedTargetOf(quoted),
      quoted.backend
    );
    const reached = [
      ...answers.flatMap(({ entities }) => entities),
      ...(yield* reachApplied(yield* appliedOf(quoted))),
    ];
    yield* refuseOtherReach(spent, reached);
    const response = yield* runAction(quoted, reached);
    return {
      changed: yield* afterActing(readBack(quoted.action, reached)),
      response,
    };
  })
);

const isStrings = Schema.is(Schema.Array(Schema.String));
const isCount = Schema.is(Schema.Finite);

/** An attribute that lists ids, such as a scene's entity_id; anything else lists none. */
const asStrings = (value: Schema.Json | undefined): readonly string[] =>
  isStrings(value) ? value : [];

/** An entity's backend prefix, to name its members in layer ids. */
const prefixOf = (id: string) => id.slice(0, id.indexOf(":") + 1);

export const listScenesLive = implement(listScenes, ({ area, cursor, limit }) =>
  Effect.gen(function* scenes() {
    const { problems, states } = yield* everyState;
    const found = states
      .filter((state) => state.kind === "scene")
      .map((state) => ({
        area: state.area,
        entities: asStrings(state.attributes.entity_id).map(
          (member) => `${prefixOf(state.entity)}${member}`
        ),
        entity: state.entity,
        // A scene's state is when it was last activated.
        lastActivated: state.state === "unknown" ? null : state.state,
        name: state.name,
      }))
      .filter((scene) => area === undefined || scene.area === area);
    const log = yield* EvlogLogger;
    log.set({ home: { byArea: area !== undefined, scenes: found.length } });
    const { next_cursor, page } = pageOf(found, cursor, limit);
    return { next_cursor, problems, scenes: page };
  })
);

const requireKind = (entity: string, kinds: readonly string[]) =>
  stateById(entity).pipe(
    Effect.flatMap((state) =>
      kinds.includes(state.kind)
        ? Effect.succeed(state)
        : Effect.fail(new NotFound({ id: entity, kind: "entity" }))
    )
  );

export const activateSceneLive = implement(
  activateScene,
  ({ scene, transition }) =>
    Effect.gen(function* activate() {
      const log = yield* EvlogLogger;
      log.set({ home: { action: "scene" } });
      yield* requireKind(scene, ["scene"]);
      // A scene is as sensitive as itself and what it sets.
      const target = { entities: [scene] };
      const data = transition === undefined ? {} : { transition };
      const reached = yield* guardSensitive(
        "scene.turn_on",
        target,
        undefined,
        data
      );
      yield* runAction(
        {
          action: "scene.turn_on",
          data,
          target,
        },
        reached
      );
      return { activated: scene };
    })
);

export const listAutomationsLive = implement(
  listAutomations,
  ({ cursor, limit }) =>
    Effect.gen(function* automations() {
      const { problems, states } = yield* everyState;
      const found = states
        .filter(
          (state) => state.kind === "automation" || state.kind === "script"
        )
        .map((state) => {
          const kind: "automation" | "script" =
            state.kind === "script" ? "script" : "automation";
          const current = isCount(state.attributes.current)
            ? state.attributes.current
            : 0;
          return {
            description: text(state.attributes.description),
            enabled:
              kind === "script"
                ? state.state !== "unavailable"
                : state.state === "on",
            entity: state.entity,
            kind,
            lastTriggered: text(state.attributes.last_triggered),
            name: state.name,
            running: kind === "script" ? state.state === "on" : current > 0,
          };
        });
      const log = yield* EvlogLogger;
      log.set({ home: { automations: found.length } });
      const { next_cursor, page } = pageOf(found, cursor, limit);
      return { automations: page, next_cursor, problems };
    })
);

/** What running takes: a script its variables, an automation whether to skip conditions. */
const runData = (
  kind: string,
  skipConditions: boolean | undefined,
  variables: Readonly<Record<string, Schema.Json>> | undefined
) => {
  if (kind !== "script") {
    return { skip_condition: skipConditions === true };
  }
  return variables === undefined ? {} : { variables: { ...variables } };
};

export const runAutomationLive = implement(
  runAutomation,
  ({ automation, skipConditions, variables }) =>
    Effect.gen(function* run() {
      const log = yield* EvlogLogger;
      log.set({ home: { action: kindOfId(automation) } });
      const state = yield* requireKind(automation, ["automation", "script"]);
      const target = { entities: [automation] };
      const action =
        state.kind === "script" ? "script.turn_on" : "automation.trigger";
      // Runs without asking only when the trusted setting lists it.
      const data = runData(state.kind, skipConditions, variables);
      const reached = yield* guardSensitive(action, target, undefined, data);
      yield* runAction({ action, data, target }, reached);
      return { ran: automation };
    })
);

export const enableAutomationLive = implement(
  enableAutomation,
  ({ automation, enabled }) =>
    Effect.gen(function* enable() {
      const log = yield* EvlogLogger;
      log.set({ home: { action: "automation", enabled } });
      yield* requireKind(automation, ["automation"]);
      const action = enabled ? "automation.turn_on" : "automation.turn_off";
      const target = { entities: [automation] };
      // Turning an untrusted automation on or off (an alarm's, say) asks, as running it does.
      const reached = yield* guardSensitive(action, target);
      yield* runAction({ action, target }, reached);
      return { automation, enabled };
    })
);

/** The line approval-gate shows the person deciding a held call-sensitive; the whole call has it all. */
export const describeSensitiveLive = implementDescription(
  describeSensitive,
  (input) => {
    const held = quotedCall.line(input);
    return held.startsWith(REFUSED) ? held : firstLine(input.words);
  }
);
