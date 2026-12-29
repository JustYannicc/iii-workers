// The engine's lists by app and by function, made in one pass over each, so describing an app
// looks things up and never searches a list of thousands.
import { Option, Schema } from "effect";
import { FlowPictureSchema } from "iii-effect-flow/picture";
import type { FlowPicture } from "iii-effect-flow/picture";

import type {
  ListedFunction,
  ListedObserver,
  ListedSchedule,
  ListedWorker,
  Snapshot,
} from "./engine.ts";
import type { AppRef } from "./shapes.ts";
import { appTitle, functionTitle } from "./words.ts";

const DEFAULT = "default";
const CONFIG_CHANGE = /::on[-_]config[-_]change$/u;

/** A function as the engine names one: its id, in a namespace when it is not the default. */
export interface Ref {
  readonly function_id: string;
  readonly namespace?: string | null | undefined;
}

/** An app's name: the worker's, with its namespace before it anywhere but in the default one. */
const nameIn = (namespace: string | null | undefined, name: string) =>
  (namespace ?? DEFAULT) === DEFAULT ? name : `${namespace}/${name}`;

const keyOf = ({ function_id, namespace }: Ref) =>
  `${namespace ?? DEFAULT}/${function_id}`;

/** How the functions begin that a browser tab registers to hear of changes: no app's. */
export const TAB = "iii::";
const isTab = (id: string) => id.startsWith(TAB);

const settingsPin = Schema.decodeUnknownOption(
  Schema.Struct({ "input.id": Schema.Struct({ $eq: Schema.String }) })
);
const conditions = Schema.decodeUnknownOption(
  Schema.Struct({ $and: Schema.Array(Schema.Json) })
);
const flowOf = Schema.decodeUnknownOption(FlowPictureSchema);
const titled = Schema.decodeUnknownOption(
  Schema.Struct({ title: Schema.NonEmptyString })
);

/** The settings entry an observer of iii's settings follows, when it names one. */
const settingsIdOf = ({ filters }: ListedObserver): string | undefined => {
  const all = Option.match(conditions(filters), {
    onNone: () => [filters],
    onSome: ({ $and }) => $and,
  });
  for (const each of all) {
    const pin = settingsPin(each);
    if (Option.isSome(pin)) {
      return pin.value["input.id"].$eq;
    }
  }
  return undefined;
};

/** What a person would not call a reaction: a page's files, a setting, the engine's own news. */
const isWiring = (observer: ListedObserver) =>
  observer.state === "disposed" ||
  isTab(observer.target.function_id) ||
  observer.function_id.startsWith("configuration::") ||
  observer.function_id.startsWith("ade::ui::") ||
  observer.function_id.startsWith("engine::");

export interface Index {
  readonly snapshot: Snapshot;
  /** The apps, by name. */
  readonly workers: ReadonlyMap<string, ListedWorker>;
  readonly functions: ReadonlyMap<string, ListedFunction>;
  /** The functions of each app. */
  readonly served: ReadonlyMap<string, readonly ListedFunction[]>;
  /** The observers that run a function of each app. */
  readonly reacting: ReadonlyMap<string, readonly ListedObserver[]>;
  /** The observers of each function. */
  readonly observing: ReadonlyMap<string, readonly ListedObserver[]>;
  /** The schedules that run a function of each app, where the cron worker lists them. */
  readonly scheduled: ReadonlyMap<string, readonly ListedSchedule[]>;
  readonly flows: ReadonlyMap<string, readonly FlowPicture[]>;
  /** The settings entry of each app that has one. */
  readonly settings: ReadonlyMap<string, string>;
}

const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
};

const byFunction = (listed: Snapshot["functions"]) => {
  const functions = new Map<string, ListedFunction>();
  const served = new Map<string, ListedFunction[]>();
  const flows = new Map<string, FlowPicture[]>();
  for (const fn of listed) {
    if (!isTab(fn.function_id)) {
      const app = nameIn(fn.namespace, fn.worker_name ?? "");
      functions.set(keyOf(fn), fn);
      add(served, app, fn);
      const flow = flowOf(fn.metadata?.flow);
      if (Option.isSome(flow)) {
        add(flows, app, flow.value);
      }
    }
  }
  return { flows, functions, served };
};

/** The app a function belongs to, and whether the function is really there. */
interface Owner {
  readonly installed: boolean;
  readonly name: string;
}

/** The app that serves `ref`: the one registered, else the one its id names. */
export const ownerOf = (
  { functions }: Pick<Index, "functions">,
  ref: Ref
): Owner => {
  const fn = functions.get(keyOf(ref));
  const [prefix = ref.function_id] = ref.function_id.split("::");
  return {
    installed: fn !== undefined,
    name: nameIn(ref.namespace, fn?.worker_name ?? prefix),
  };
};

const byObserver = (
  listed: Snapshot["observers"],
  known: Pick<Index, "functions">
) => {
  const reacting = new Map<string, ListedObserver[]>();
  const observing = new Map<string, ListedObserver[]>();
  const settings = new Map<string, string>();
  for (const observer of listed) {
    const { name } = ownerOf(known, observer.target);
    if (CONFIG_CHANGE.test(observer.target.function_id)) {
      const id = settingsIdOf(observer);
      if (id !== undefined) {
        settings.set(name, id);
      }
    }
    if (!isWiring(observer)) {
      add(reacting, name, observer);
      add(observing, keyOf(observer), observer);
    }
  }
  return { observing, reacting, settings };
};

const bySchedule = (
  listed: Snapshot["schedules"],
  known: Pick<Index, "functions">
) => {
  const scheduled = new Map<string, ListedSchedule[]>();
  for (const schedule of listed ?? []) {
    const id = schedule.target?.function_id ?? undefined;
    if (id !== undefined) {
      const { name } = ownerOf(known, {
        function_id: id,
        namespace: schedule.target?.namespace,
      });
      add(scheduled, name, schedule);
    }
  }
  return scheduled;
};

/** The lists by app and by function, for everything `describe` looks up. */
export const indexOf = (snapshot: Snapshot): Index => {
  const functions = byFunction(snapshot.functions);
  const observers = byObserver(snapshot.observers, functions);
  const workers = new Map<string, ListedWorker>();
  for (const worker of snapshot.workers) {
    const app = nameIn(worker.namespace, worker.name);
    // A command line's connection, or a browser tab's, offers nothing: it is no app.
    const offers = functions.served.has(app) || observers.reacting.has(app);
    if (!workers.has(app) && (worker.runtime === "engine" || offers)) {
      workers.set(app, worker);
    }
  }
  return {
    ...functions,
    ...observers,
    scheduled: bySchedule(snapshot.schedules, functions),
    snapshot,
    workers,
  };
};

export const functionOf = (index: Index, ref: Ref) =>
  index.functions.get(keyOf(ref));

export const observersOf = (index: Index, ref: Ref) =>
  index.observing.get(keyOf(ref)) ?? [];

/** An app as others name it: its title without the namespace its name may carry. */
export const refTo = (name: string): AppRef => ({
  app: name,
  title: appTitle(name.split("/").at(-1) ?? name),
});

/** The title a function gives itself on its metadata, else its id in words. */
export const titleOf = (
  fn: ListedFunction | undefined,
  id: string,
  words: (id: string) => string = functionTitle
): string =>
  Option.match(titled(fn?.metadata), {
    onNone: () => words(id),
    onSome: ({ title }) => title,
  });

/**
 * Everything the apps are described from, as one text to compare. The next time a schedule runs is
 * left out, since it passes on its own, and so is what no app is made of.
 */
export const printOf = (index: Index): string =>
  JSON.stringify(
    [...index.workers].map(([app, worker]) => [
      worker,
      index.served.get(app),
      index.reacting.get(app),
      index.scheduled.get(app)?.map(({ next_at: _passes, ...rest }) => rest),
      index.settings.get(app),
    ])
  );
