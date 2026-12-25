// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/own.contracts.ts), typed failures included.
//
// A paid podcast's address is the person's key to it. It is held in one place, `typed`, for as
// long as its form is open: an atom keeps the argument it was last set with, so the calls that
// send it take it from there and are never handed it.
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type { Mutable } from "effect/Types";
import {
  action,
  consoleRuntime,
  live,
  noAnswer,
  query,
  requireConnected,
} from "iii-effect-ui";
import { call } from "iii-effect/client";

import { looksLikeAddress } from "../../src/address-like.ts";
import { StoreUnavailable } from "../../src/errors.ts";
import {
  add,
  follow,
  importFeeds,
  listEpisodes,
  listFeeds,
  move,
  onFeedsChange,
  openFeed,
  refresh,
  remove,
  resume,
  search,
  unfollow,
} from "../../src/own.contracts.ts";
import type { EpisodeCard, Feed } from "../../src/own.contracts.ts";
import { checkedWords, problemWords } from "./words.ts";

/** The worker's own round, each minute, through the feeds whose turn it is. */
const READ_DUE = "podcasts::read-due";
/** A podcast's site may take its time, and the worker reads the feed before it answers. */
const READING = { timeout: "1 minute" } as const;

/** A database away for a moment says nothing of what was read before it. */
const unavailable = (failure: Error) =>
  noAnswer(failure) || failure instanceof StoreUnavailable;

/** Every podcast there is, those no longer followed too; read again whenever one changes. */
export const feeds = query(
  listFeeds,
  { unfollowed: true },
  [
    onFeedsChange,
    openFeed,
    follow,
    refresh,
    unfollow,
    resume,
    remove,
    READ_DUE,
  ],
  // Nobody can observe these, which take a typed address.
  { outdatedBy: [add, move, importFeeds], unavailable }
);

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
  /** Whether the sign-in is shown; only then is it sent. */
  readonly signsIn: boolean;
  readonly username: string;
}
const BLANK: TypedAddress = {
  address: "",
  open: false,
  password: "",
  signsIn: false,
  username: "",
};
export const typed = Atom.make(BLANK);

/** What is said when the person called an address open and it was kept as private all the same. */
const KEPT_PRIVATE =
  " It is kept private. If it is free after all, open it in the list and say so.";

/** Sends what is typed. It stays in the form when that fails, and is gone once it worked. */
const sendTyped = <E, R>(
  get: Atom.FnContext,
  send: (given: typeof add.input.Type) => Effect.Effect<typeof Feed.Type, E, R>
) =>
  Effect.gen(function* sendingTyped() {
    yield* requireConnected;
    const { address, open, password, signsIn, username } = get(typed);
    const given: Mutable<typeof add.input.Type> = { address: address.trim() };
    if (signsIn && username.trim() !== "") {
      given.username = username.trim();
    }
    if (signsIn && password !== "") {
      given.password = password;
    }
    if (open && !signsIn) {
      given.public = true;
    }
    const { private: isPrivate, title } = yield* send(given);
    get.set(typed, BLANK);
    return {
      note: given.public === true && isPrivate ? KEPT_PRIVATE : "",
      title,
    };
  });

const addShown = Atom.make(false);

/** Whether the person said to follow a podcast beside one that looks like the same show. */
export interface Insisted {
  readonly anyway: boolean;
}

/** Follows the podcast at the typed address, and closes the sheet. */
export const addTyped = consoleRuntime.fn<Insisted>()(({ anyway }, get) =>
  Effect.gen(function* adding() {
    const { note, title } = yield* sendTyped(get, (given) =>
      call(add, anyway ? { ...given, anyway } : given, READING)
    );
    get.set(said, `You now follow ${title}.${note}`);
    get.set(addShown, false);
  })
);

/** The podcast's name as it is being typed. Typing asks nobody anything. */
export const searchWords = Atom.make("");

/** Looks a name up, when the person asks for it. */
export const findPodcasts = action(search);

/** How the address form came to be shown: asked for, or because an address was typed as a name. */
export const addressAsked = Atom.make<"asked" | "moved" | undefined>(undefined);

/** The most a search takes. */
const LONGEST_NAME = 200;

/** Looks up what was typed as a name. An address goes to its own field instead, never to Apple. */
export const lookUp = Atom.fnSync<undefined>()((_, get) => {
  const words = get(searchWords).trim();
  if (looksLikeAddress(words)) {
    // Nothing of an address typed before goes with this one: no sign-in, no word that it is free.
    get.set(typed, { ...BLANK, address: words });
    get.set(addTyped, Atom.Reset);
    get.set(searchWords, "");
    get.set(addressAsked, "moved");
  } else if (words !== "") {
    // The line about an address that was moved is not about this name. The address stays.
    if (get(addressAsked) === "moved") {
      get.set(addressAsked, "asked");
    }
    get.set(findPodcasts, { limit: 20, query: words.slice(0, LONGEST_NAME) });
  }
});

/** Whether the sheet for adding a podcast is open. Closing it forgets what was typed in it. */
export const adding = Atom.writable(
  (get) => get(addShown),
  (ctx, open: boolean) => {
    Atom.batch(() => {
      ctx.set(typed, BLANK);
      ctx.set(searchWords, "");
      ctx.set(addressAsked, undefined);
      ctx.set(addTyped, Atom.Reset);
      ctx.set(findPodcasts, Atom.Reset);
      ctx.set(said, "");
      ctx.set(addShown, open);
    });
  }
);

/** Follows a podcast the search found, by its public address; each result has its own state. */
export const followFound = Atom.family((address: string) =>
  consoleRuntime.fn<Insisted>()(({ anyway }) =>
    Effect.andThen(
      requireConnected,
      call(
        follow,
        anyway ? { address, anyway, public: true } : { address, public: true },
        READING
      )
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
      const { note, title } = yield* sendTyped(get, (given) =>
        call(move, { ...given, id }, READING)
      );
      get.set(said, `${title} is read from its new address.${note}`);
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
      // Private until said otherwise, for a free podcast too: its new address may be a paid one.
      ctx.set(typed, BLANK);
      ctx.set(moveTyped, Atom.Reset);
      ctx.set(deleteFeed, Atom.Reset);
      ctx.set(said, "");
      // The dialog takes the place of the podcast's sheet, which it is asked from.
      ctx.set(opened, undefined);
      ctx.set(askedFor, next);
    });
  }
);

/** What is done with a podcast at once. It says itself what a check found, or what failed. */
export const changeFeed = Atom.family((id: string) =>
  consoleRuntime.fn<"check" | "follow" | "open" | "unfollow">()((what, get) =>
    Effect.gen(function* changing() {
      yield* requireConnected;
      get.set(said, "");
      if (what === "check") {
        return checkedWords((yield* call(refresh, { id }, READING)).new);
      }
      if (what === "open") {
        yield* call(openFeed, { id }, READING);
        return "Its address and links are shown from now on.";
      }
      const following = what === "follow";
      const feed = yield* call(following ? resume : unfollow, { id }, READING);
      const { title } = feed;
      if (following && !feed.followed) {
        return problemWords(feed) ?? `${title} could not be followed again.`;
      }
      // The row moves to the other list, so this is said above both, where its sheet hid it.
      get.set(opened, undefined);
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
    [refresh, onFeedsChange, openFeed, READ_DUE],
    { unavailable }
  )
);
