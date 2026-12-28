// Connect with a worker that signs its accounts in itself (steps-stand-in.ts), called the way its
// page calls it: from a console tab, through connect's own contracts. Everything connect wrote,
// logged and raised is kept, to show that nothing a step showed or a person typed reached any of it.
import { Effect, Layer, ManagedRuntime } from "effect";
import type { Exit } from "effect";
import type { WideEvent } from "evlog";
import { call, eventText, serve } from "iii-effect";

import { checksFinished, stepsList } from "../src/contracts.ts";
import { getAccountLive, listAccountsLive } from "../src/functions.ts";
import { reportAccountLive } from "../src/report.ts";
import {
  stepsCancelLive,
  stepsCheckLive,
  stepsForgetLive,
  stepsListLive,
  stepsRenameLive,
} from "../src/steps-manage.ts";
import {
  stepsBringLive,
  stepsConfirmLive,
  stepsDropBroughtLive,
} from "../src/steps-own.ts";
import { stepServices } from "../src/steps-records.ts";
import { stepsStepLive } from "../src/steps.ts";
import { makeWorld, SCOPES } from "./harness.ts";
import type { World } from "./harness.ts";
import {
  NAME,
  SERVICE,
  standIn,
  standInLayer,
  WORKER,
} from "./steps-stand-in.ts";
import type { StandIn } from "./steps-stand-in.ts";

/** Two pages of connect's, as each made its id when it loaded. */
export const PAGE = "page-aaaaaaaaaaaaaaaa";
export const OTHER_PAGE = "page-bbbbbbbbbbbbbbbb";

export interface StepsWorld {
  readonly world: World;
  readonly worker: StandIn;
  readonly events: WideEvent[];
  readonly logs: string[];
  /** How often open pages were told to read the accounts again, though none changed. */
  readonly rereads: () => number;
  /** Runs `effect` on connect as it runs now. */
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, Connect>
  ) => Promise<Exit.Exit<A, E>>;
  /** Connect restarts: what it held in memory is gone, what it wrote to iii's state stays. */
  readonly restart: () => Promise<void>;
  readonly close: () => Promise<void>;
  /** Everything connect kept, logged and raised, as one text. */
  readonly everything: () => string;
}

/** What connect's stand-in engine provides. */
type Connect = Layer.Success<World["layer"]>;

/** The service, as its worker registered it: keeping several accounts unless it says one. */
const registeredAs = (accounts: "one" | "several" = "several") =>
  stepServices.set(SERVICE, {
    accounts,
    id: SERVICE,
    kept: "on_machine",
    name: NAME,
    worker: WORKER,
  });

/** Connect, called from a console tab (or as `caller`), beside a worker that signs in by steps. */
export const stepsWorld = (
  given: {
    readonly caller?: string;
    readonly worker?: StandIn;
    readonly accounts?: "one";
  } = {}
): StepsWorld => {
  const registered = registeredAs(given.accounts);
  const events: WideEvent[] = [];
  const logs: string[] = [];
  const worker = given.worker ?? standIn();
  let rereads = 0;
  const world = makeWorld(
    {
      caller: { worker: given.caller ?? "browser:tab-1" },
      onEvent: (event) => {
        events.push(event);
      },
      onLog: (_level, message) => {
        logs.push(message);
      },
    },
    ({ functionId }, proceed) => {
      if (functionId !== checksFinished.id) {
        return proceed;
      }
      rereads += 1;
      return Effect.succeed({});
    }
  );
  const served = Layer.mergeAll(
    standInLayer(worker),
    serve(
      getAccountLive,
      listAccountsLive,
      stepsStepLive,
      stepsBringLive,
      stepsConfirmLive,
      stepsDropBroughtLive,
      stepsCancelLive,
      stepsCheckLive,
      stepsForgetLive,
      stepsListLive,
      stepsRenameLive,
      reportAccountLive
    )
  );
  // Connect with the functions served for as long as it runs, as on an engine: one call's end
  // does not take them away from another still under way.
  const start = () =>
    ManagedRuntime.make(Layer.provideMerge(served, world.layer));
  let runtime = start();
  const run = async <A, E>(effect: Effect.Effect<A, E, Connect>) =>
    await runtime.runPromiseExit(registered.pipe(Effect.andThen(effect)));
  return {
    close: async () => {
      await runtime.dispose();
    },
    events,
    everything: () =>
      [
        eventText(events),
        logs.join("\n"),
        JSON.stringify(world.events),
        ...SCOPES.map((scope) => JSON.stringify(world.records(scope))),
      ].join("\n"),
    logs,
    rereads: () => rereads,
    restart: async () => {
      await runtime.dispose();
      runtime = start();
    },
    run,
    world,
    worker,
  };
};

/** The service's row as the page reads it. */
export const rowNow = async (steps: StepsWorld) => {
  const exit = await steps.run(call(stepsList, {}));
  return exit._tag === "Success"
    ? exit.value.services.find((service) => service.id === SERVICE)
    : undefined;
};

/** The names of the service's accounts as the page lists them now. */
export const accountsNow = async (
  steps: StepsWorld
): Promise<readonly string[]> => {
  const row = await rowNow(steps);
  return row?.accounts.map((each) => each.account) ?? [];
};

type ListedStep = NonNullable<Awaited<ReturnType<typeof rowNow>>>["accounts"];

/** Accounts as listed, without when each was last checked: a time every test makes anew. */
export const undated = (accounts: ListedStep | undefined) =>
  accounts?.map(({ checked_at: _checked, ...account }) => account);
