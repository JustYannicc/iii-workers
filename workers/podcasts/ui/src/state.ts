// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/own.contracts.ts), typed failures included.
//
// A paid podcast's address is the person's key to it. It is held in one place, `typed`, for as
// long as its form is open: an atom keeps the argument it was last set with, so the calls that
// send it take it from there and are never handed it.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type { Mutable } from "effect/Types";
import {
  action,
  consoleRuntime,
  live,
  query,
  requireConnected,
} from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  add,
  follow,
  importFeeds,
  listEpisodes,
  listFeeds,
  move,
  onFeedsChange,
  refresh,
  remove,
  resume,
  search,
  unfollow,
} from "../../src/own.contracts.ts";
import type { EpisodeCard, Feed } from "../../src/own.contracts.ts";
import { checkedWords } from "./words.ts";

/** The worker's own round, each minute, through the feeds whose turn it is. */
const READ_DUE = "podcasts::read-due";
/** A podcast's site may take its time, and the worker reads the feed before it answers. */
const READING = { timeout: "1 minute" } as const;
const IMPORTING = { timeout: "3 minutes" } as const;

/** Every podcast there is, those no longer followed too; read again whenever one changes. */
export const feeds = query(listFeeds, { unfollowed: true }, [
  onFeedsChange,
  follow,
  refresh,
  unfollow,
  resume,
  remove,
  READ_DUE,
]);

/** Whether the podcasts no longer followed are shown. */
export const stoppedShown = Atom.make(false);

/** What the last change did, said once at the top of the list. */
export const said = Atom.make("");

/** An address as it is being typed, with the sign-in some feeds ask for. */
export interface TypedAddress {
  readonly address: string;
  /** Whether the person said anybody can open it; without that the worker keeps it private. */
  readonly open: boolean;
  readonly password: string;
  readonly username: string;
}
const BLANK: TypedAddress = {
  address: "",
  open: false,
  password: "",
  username: "",
};
export const typed = Atom.make(BLANK);

/** Sends what is typed. It stays in the form when that fails, and is gone once it worked. */
const sendTyped = <A, E, R>(
  get: Atom.FnContext,
  send: (given: typeof add.input.Type) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* sendingTyped() {
    yield* requireConnected;
    const { address, open, password, username } = get(typed);
    const given: Mutable<typeof add.input.Type> = { address: address.trim() };
    if (username.trim() !== "") {
      given.username = username.trim();
    }
    if (password !== "") {
      given.password = password;
    }
    if (open) {
      given.public = true;
    }
    const sent = yield* send(given);
    get.set(typed, BLANK);
    return sent;
  });

const addShown = Atom.make(false);

/** Follows the podcast at the typed address, and closes the sheet. */
export const addTyped = consoleRuntime.fn<undefined>()((_given, get) =>
  Effect.gen(function* adding() {
    const { title } = yield* sendTyped(get, (given) =>
      call(add, given, READING)
    );
    get.set(said, `You now follow ${title}.`);
    get.set(addShown, false);
  })
);

/** The podcast's name as it is being typed. Typing asks nobody anything. */
export const searchWords = Atom.make("");

/** Looks a name up, when the person asks for it. */
export const findPodcasts = action(search);

/** Whether the sheet for adding a podcast is open. Closing it forgets what was typed in it. */
export const adding = Atom.writable(
  (get) => get(addShown),
  (ctx, open: boolean) => {
    Atom.batch(() => {
      ctx.set(typed, BLANK);
      ctx.set(searchWords, "");
      ctx.set(addTyped, Atom.Reset);
      ctx.set(findPodcasts, Atom.Reset);
      ctx.set(said, "");
      ctx.set(addShown, open);
    });
  }
);

/** Follows a podcast the search found, by its public address; each result has its own state. */
export const followFound = Atom.family((address: string) =>
  consoleRuntime.fn<undefined>()(() =>
    Effect.andThen(
      requireConnected,
      call(follow, { address, public: true }, READING)
    )
  )
);

/** What the person asked to do to a podcast that takes a dialog, and to which. */
export interface Asked {
  readonly feed: typeof Feed.Type;
  readonly what: "delete" | "move";
}
const askedFor = Atom.make<Asked | undefined>(undefined);

/** Reads the asked podcast from the typed address from now on. */
export const moveTyped = consoleRuntime.fn<{ readonly id: string }>()(
  ({ id }, get) =>
    Effect.gen(function* moving() {
      const { title } = yield* sendTyped(get, (given) =>
        call(move, { ...given, id }, READING)
      );
      get.set(said, `${title} is read from its new address.`);
      get.set(askedFor, undefined);
    })
);

/** The podcast whose episodes are shown. */
export const opened = Atom.make<string | undefined>(undefined);

/** Deletes a podcast for good. */
export const deleteFeed = consoleRuntime.fn<typeof remove.input.Type>()(
  (feed, get) =>
    Effect.gen(function* deleting() {
      yield* requireConnected;
      yield* call(remove, feed);
      get.set(said, `${feed.title} is deleted.`);
      get.set(askedFor, undefined);
    })
);

/** The dialog that is open, if one is. Opening or closing one forgets what was typed in it. */
export const asked = Atom.writable(
  (get) => get(askedFor),
  (ctx, next: Asked | undefined) => {
    Atom.batch(() => {
      ctx.set(typed, BLANK);
      ctx.set(moveTyped, Atom.Reset);
      ctx.set(deleteFeed, Atom.Reset);
      ctx.set(said, "");
      ctx.set(askedFor, next);
    });
  }
);

/** What a podcast's menu does at once. Its row says what a check found, or what failed. */
export const changeFeed = Atom.family((id: string) =>
  consoleRuntime.fn<"check" | "follow" | "unfollow">()((what, get) =>
    Effect.gen(function* changing() {
      yield* requireConnected;
      get.set(said, "");
      if (what === "check") {
        return checkedWords((yield* call(refresh, { id }, READING)).new);
      }
      const following = what === "follow";
      const { title } = yield* call(following ? resume : unfollow, { id });
      // The row moves to the other list, so this is said above both.
      get.set(
        said,
        following
          ? `You follow ${title} again.`
          : `You no longer follow ${title}. Its episodes are kept.`
      );
      return "";
    })
  )
);

const EPISODES = 20;
/** The most the worker answers at once. */
const EPISODES_AT_ONCE = 200;

/** How many of a podcast's episodes are asked for. */
const wanted = Atom.family((_id: string) => Atom.make(EPISODES));

/** Asks for more of a podcast's episodes. */
export const moreEpisodes = Atom.fnSync<string>()((id, get) => {
  get.set(wanted(id), get(wanted(id)) + EPISODES);
});

const readEpisodes = (id: string, most: number) =>
  Effect.gen(function* readingEpisodes() {
    const found: (typeof EpisodeCard.Type)[] = [];
    let cursor: string | null = null;
    do {
      const input: Mutable<typeof listEpisodes.input.Type> = {
        feed_id: id,
        limit: Math.min(most - found.length, EPISODES_AT_ONCE),
      };
      if (cursor !== null) {
        input.cursor = cursor;
      }
      const page: typeof listEpisodes.output.Type = yield* call(
        listEpisodes,
        input
      );
      found.push(...page.episodes);
      cursor = page.episodes.length === 0 ? null : page.next_cursor;
    } while (cursor !== null && found.length < most);
    return { episodes: found, more: cursor !== null };
  });

/** A podcast's newest episodes, and whether there are more. */
export const episodes = Atom.family((id: string) =>
  live(
    (get) => readEpisodes(id, get(wanted(id))),
    [refresh, onFeedsChange, READ_DUE]
  )
);

/** A file as the browser hands it over: read only when it is sent. */
export interface PickedFile {
  readonly size: number;
  readonly text: () => Promise<string>;
}

/** The picked file cannot be sent. */
export class FileUnusable extends Data.TaggedError("FileUnusable")<{
  readonly reason: "too_large" | "unreadable";
}> {}

/** The contract's own bound on a list. */
const LARGEST_LIST = 5_000_000;

const importing = Atom.make(false);

/** Follows every podcast in a file. The list can hold private addresses, so only the file is kept. */
export const importFile = consoleRuntime.fn<PickedFile>()((file) =>
  Effect.gen(function* importingFile() {
    yield* requireConnected;
    if (file.size > LARGEST_LIST) {
      return yield* new FileUnusable({ reason: "too_large" });
    }
    const opml = yield* Effect.tryPromise({
      catch: () => new FileUnusable({ reason: "unreadable" }),
      try: async () => await file.text(),
    });
    if (opml.trim() === "") {
      return yield* new FileUnusable({ reason: "unreadable" });
    }
    return yield* call(importFeeds, { opml }, IMPORTING);
  })
);

/** Whether the import dialog is open; it opens without the last import's answer. */
export const importShown = Atom.writable(
  (get) => get(importing),
  (ctx, open: boolean) => {
    Atom.batch(() => {
      ctx.set(importFile, Atom.Reset);
      ctx.set(said, "");
      ctx.set(importing, open);
    });
  }
);
