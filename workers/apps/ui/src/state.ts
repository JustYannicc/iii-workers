// The page's state and data, as Effect atoms: no React here, so tests read them directly. Both
// reads go through the worker's own contracts and are made again when apps::on-changed runs.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  action,
  consoleRuntime,
  live,
  query,
  standingOf,
  tabReturn,
  visit,
} from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  changed,
  get,
  getAutomation,
  list,
  listAutomations,
  runAutomation,
  switchAutomation,
} from "../../src/page-contracts.ts";
import type { AppSummary } from "../../src/shapes.ts";
import { mapRead, view } from "./map-state.ts";

/** A saved automation as apps::automations::list has it. */
export type SavedRow =
  (typeof listAutomations.output.Type)["automations"][number];

/** One run of it. */
export type Run = (typeof getAutomation.output.Type)["runs"][number];

/** What is typed in the search field. */
export const search = Atom.make("");

/** The app whose view is open, by its name; none while the list is shown. */
export const opened = Atom.make<string | undefined>(undefined);

/** The app whose view was just left: its row takes the focus back. */
export const left = Atom.make<string | undefined>(undefined);

/** Whether the parts of iii are unfolded. */
export const unfolded = Atom.make(false);

/**
 * What a person does here outdates what was read before it, also when they leave at once: an
 * automation they switched off never comes back as on.
 */
const outdatedBy = [switchAutomation, runAutomation];

/**
 * Every app, as apps::list has them. Read again by itself while it lacks the automations kept here:
 * no event tells that their store answers again.
 */
export const apps = live(() => call(list, {}), [changed], {
  complete: ({ automations_unread }) => automations_unread !== true,
  outdatedBy,
  remember: "apps",
});

/** One app's view, by its name. */
export const appView = Atom.family((app: string) =>
  query(get, { app }, [changed], { outdatedBy })
);

/** The list in the parts the page shows, those that match the search. */
export interface Groups {
  readonly automations: readonly AppSummary[];
  readonly apps: readonly AppSummary[];
  readonly partsOfIii: readonly AppSummary[];
}

/** Every word typed is somewhere in the app's title, name or sentence. */
const matches = (words: readonly string[]) => (app: AppSummary) => {
  const text = `${app.title} ${app.app} ${app.description}`.toLowerCase();
  return words.every((word) => text.includes(word));
};

export const groupsOf = (all: readonly AppSummary[], typed: string): Groups => {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);
  const found = all.filter(matches(words));
  const own = found.filter(({ part_of_iii }) => !part_of_iii);
  return {
    apps: own.filter(({ kind }) => kind === "app"),
    automations: own.filter(({ kind }) => kind === "automation"),
    partsOfIii: found.filter(({ part_of_iii }) => part_of_iii),
  };
};

/** What the list shows for the search as it is. */
export const groups = Atom.make((get_) =>
  AsyncResult.map(get_(apps), ({ apps: all }) => groupsOf(all, get_(search)))
);

/** The names of the apps there are, so a link leads only to one that opens. */
export const names = Atom.make(
  (get_): ReadonlySet<string> =>
    new Set(
      AsyncResult.getOrElse(get_(apps), () => ({ apps: [] })).apps.map(
        ({ app }) => app
      )
    )
);

/**
 * The automations as they were read: only what this visit read may be switched, run or removed. Read
 * again when the person comes back to the tab too: no event tells that the rules changed.
 */
export const savedRows = query(listAutomations, {}, [changed, tabReturn], {
  outdatedBy,
});

/** Whether an agent may build one here; undefined until that is known. */
export const canBuild = Atom.make(
  (get_): boolean | undefined =>
    Option.getOrUndefined(AsyncResult.value(get_(savedRows)))?.canSave
);

/**
 * Whether the automations could not be read and nothing of them is known: an automation's switch and
 * runs are then missing for that reason, and not because it has none.
 */
export const savedUnread = Atom.make((get_): boolean => {
  const read = get_(savedRows);
  return AsyncResult.isFailure(read) && Option.isNone(AsyncResult.value(read));
});

/** The automations the person keeps here, by id: whether each is on, and why one was stopped. */
export const saved = Atom.make((get_): ReadonlyMap<string, SavedRow> => {
  const read = Option.getOrUndefined(AsyncResult.value(get_(savedRows)));
  return new Map(read?.automations.map((row) => [row.id, row]));
});

/** Whether the list says that it lacks the automations kept here, as they could not be read. */
export const isLacking = Atom.make(
  (get_): boolean =>
    Option.getOrUndefined(AsyncResult.value(get_(apps)))?.automations_unread ===
    true
);

/**
 * Whether the list is still the one an earlier visit ended with: what it lacked then may be back. Only
 * until this visit's first read of it ended, also when that failed.
 */
const isFromBefore = Atom.make((get_): boolean => {
  const now = get_(visit);
  const listed = get_(apps);
  const standing = standingOf(listed, now);
  return (
    AsyncResult.isSuccess(listed) &&
    standing.kind === "updating" &&
    standing.at < now.began
  );
});

/** What the page cannot show because the automations could not be read, for the person. */
export const notShown = Atom.make((get_): string | undefined => {
  const name = get_(opened);
  if (name === undefined && get_(view) === "map") {
    return undefined;
  }
  if (name === undefined && get_(isLacking) && !get_(isFromBefore)) {
    return "any you saved are not shown";
  }
  if (!get_(savedUnread)) {
    return undefined;
  }
  if (name !== undefined) {
    // One that cannot be read itself says so in its own place.
    const app = Option.getOrUndefined(AsyncResult.value(get_(appView(name))));
    return app?.on === undefined
      ? undefined
      : "its switch and its latest runs are not shown";
  }
  const listed = Option.getOrUndefined(AsyncResult.value(get_(apps)));
  return listed?.apps.some(({ on }) => on !== undefined) === true
    ? "one that was paused would show as off"
    : undefined;
});

/**
 * One saved automation with its latest runs. Read again when something changed and when one is
 * started from anywhere; how a run goes on is told by no event, so the page has a Refresh for it.
 * Not kept for the next visit: it holds every step whole, with whom it writes to and what it says.
 */
export const savedView = Atom.family((id: string) =>
  query(getAutomation, { id }, [changed, runAutomation], { remember: false })
);

type Read = AsyncResult.AsyncResult<unknown, unknown>;

/**
 * The reads behind what is on screen: the list's or the open app's, and the automations' where one of
 * them is on it. These say for themselves that they could not be read.
 */
const shown = Atom.make((get_): readonly Read[] => {
  const name = get_(opened);
  if (name === undefined && get_(view) === "map") {
    return [get_(mapRead)];
  }
  if (name === undefined) {
    const listed = get_(apps);
    return get_(notShown) === undefined ? [listed, get_(savedRows)] : [listed];
  }
  const app = get_(appView(name));
  const isSaved =
    Option.getOrUndefined(AsyncResult.value(app))?.on !== undefined;
  return isSaved && get_(notShown) === undefined
    ? [app, get_(savedRows)]
    : [app];
});

/** The one of them that is not from this visit, for the page to say so; none once all are. */
export const behind = Atom.make((get_) =>
  get_(shown).find((result) => "at" in standingOf(result, get_(visit)))
);

/** Reads again what is on screen. */
export const readAgain = Atom.fnSync<undefined>()((_input, get_) => {
  const name = get_(opened);
  if (name === undefined && get_(view) === "map") {
    get_.refresh(mapRead);
    return;
  }
  get_.refresh(apps);
  get_.refresh(savedRows);
  if (name !== undefined) {
    get_.refresh(appView(name));
  }
});

/** Switching one on or off, by its id, so two never share a failure. */
export const switching = Atom.family((_id: string) => action(switchAutomation));

/** Starting one now, by its id. */
export const starting = Atom.family((_id: string) => action(runAutomation));

/** Taking one out of the list, by its id, then back to the list it is no longer in. */
export const removing = Atom.family((_id: string) =>
  consoleRuntime.fn<{ readonly id: string }>()(({ id }, get_) =>
    call(switchAutomation, { id, to: "remove" }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          get_.set(opened, undefined);
        })
      )
    )
  )
);
