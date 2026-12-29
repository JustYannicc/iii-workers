// What an action would reach, and running it. The home layer judges a call by what reach answers
// before it calls act; nothing here decides whether a call may run, so both take calls from the
// layer alone (`fromLayer`): an agent or another worker calling act directly is refused.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { fromLayer } from "smart-home/backend";

import { act, reach } from "../contracts.ts";
import { domainOf, scrubJson } from "../model.ts";
import { factsOf, nobodyHome, touchedBy, withMembers } from "../reach.ts";
import { rawStates, referencedBy, registry, runAction } from "./home.ts";

const targetCounts = (target: (typeof act.input.Type)["target"]) => ({
  areas: target?.areas?.length ?? 0,
  devices: target?.devices?.length ?? 0,
  entities: target?.entities?.length ?? 0,
});

export const reachLive = implement(reach, ({ action, target }) =>
  Effect.gen(function* whatItReaches() {
    yield* fromLayer();
    const [reg, raw, referenced] = yield* Effect.all(
      [registry, rawStates, referencedBy(target)],
      { concurrency: "unbounded" }
    );
    // Home Assistant expands an old-style group into those of its members the action applies to
    // and drops the group itself; the layer is told the group too, since every entity a call
    // names is reported back, and judges the members.
    const groups = (target?.entities ?? []).filter(
      (entity) => domainOf(entity) === "group"
    );
    const touched = touchedBy(reg, action, referenced, raw);
    const reached = [...new Set([...groups, ...withMembers(touched, raw)])];
    // What the target resolves to, which the layer sends act by id: not a group's or a scene's
    // members, which are judged only, nor a script an action runs by name (script.<name>).
    const targeted = new Set([
      ...groups,
      ...touched.filter((entity) => entity !== action),
    ]);
    const log = yield* EvlogLogger;
    log.set({
      home: { action, reached: reached.length, target: targetCounts(target) },
    });
    return {
      entities: factsOf(reg, raw, reached, targeted),
      nobodyHome: nobodyHome(raw),
    };
  })
);

const isJson = Schema.is(Schema.Json);

export const actLive = implement(act, (input) =>
  Effect.gen(function* runIt() {
    yield* fromLayer();
    const log = yield* EvlogLogger;
    // The action and counts of its targets; its data may hold a door code.
    log.set({
      home: { action: input.action, target: targetCounts(input.target) },
    });
    const response = yield* runAction(input);
    return { response: isJson(response) ? scrubJson(response) : null };
  })
);
