// Adding a podcast, in a sheet: found by its name, or by the address of its feed when the person asks
// for that. What was typed is kept while the sheet is open, and closing it forgets everything.
import { Button } from "console-blocks/ui/button";
import { Field, FieldDescription, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "console-blocks/ui/sheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  useAtom,
  useAtomMount,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { Check } from "lucide-react";

import type { Feed, search } from "../../src/own.contracts.ts";
import { AddressFields, Picture, Problem } from "./bits.tsx";
import {
  addressAsked,
  adding,
  addTyped,
  findPodcasts,
  followFound,
  lookUp,
  searchWords,
  typed,
} from "./state.ts";
import {
  failureWords,
  foundWords,
  looksFollowed,
  searchNotice,
} from "./words.ts";

type Found = (typeof search.output.Type)["podcasts"][number];
type Feeds = readonly (typeof Feed.Type)[];

/** The podcasts in the list that are no longer followed. */
const stoppedOf = (feeds: Feeds) =>
  new Set(feeds.filter((feed) => !feed.followed).map((feed) => feed.id));

/** Follows a podcast the person says is wanted beside one that looks like the same show. */
const FollowAnyway = ({ onPress }: { readonly onPress: () => void }) => (
  <Button
    className="self-start"
    onClick={onPress}
    size="sm"
    type="button"
    variant="outline"
  >
    Follow it too
  </Button>
);

/** One podcast the search found. */
const FoundRow = ({
  feeds,
  found,
}: {
  readonly feeds: Feeds;
  readonly found: Found;
}) => {
  const [followed, followIt] = useAtom(followFound(found.address));
  const inList =
    AsyncResult.isSuccess(followed) ||
    feeds.some((feed) => feed.followed && feed.address === found.address);
  return (
    <li className="flex flex-col gap-2 border-b py-3 last:border-b-0">
      <div className="flex items-center gap-3">
        <Picture image={found.image} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium break-words">{found.title}</span>
          <span className="text-muted-foreground text-sm break-words">
            {foundWords(found)}
          </span>
        </div>
        {inList ? (
          <span className="text-muted-foreground flex items-center gap-1 text-sm">
            <Check aria-hidden className="size-4" />
            Following
          </span>
        ) : (
          <Button
            aria-label={`Follow ${found.title}`}
            disabled={followed.waiting}
            onClick={() => {
              followIt({ anyway: false });
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {followed.waiting ? "Following…" : "Follow"}
          </Button>
        )}
      </div>
      {AsyncResult.isFailure(followed) && !followed.waiting && !inList ? (
        <Problem words={failureWords(failureOf(followed), stoppedOf(feeds))} />
      ) : null}
      {AsyncResult.isFailure(followed) &&
      !followed.waiting &&
      looksFollowed(failureOf(followed)) ? (
        <FollowAnyway
          onPress={() => {
            followIt({ anyway: true });
          }}
        />
      ) : null}
    </li>
  );
};

/** What the last search found. */
const FoundList = ({ feeds }: { readonly feeds: Feeds }) => {
  const result = useAtomValue(findPodcasts);
  if (result.waiting) {
    return (
      <output className="text-muted-foreground block text-sm">
        Searching…
      </output>
    );
  }
  if (AsyncResult.isFailure(result)) {
    return <Problem words={failureWords(failureOf(result))} />;
  }
  if (!AsyncResult.isSuccess(result)) {
    return null;
  }
  const { podcasts } = result.value;
  const notice = searchNotice(result.value);
  return (
    <>
      {podcasts.length > 0 && (
        <ul aria-label="Podcasts found" className="flex flex-col">
          {podcasts.map((found) => (
            <FoundRow feeds={feeds} found={found} key={found.address} />
          ))}
        </ul>
      )}
      {notice !== "" && (
        <output className="text-muted-foreground block text-sm">
          {notice}
        </output>
      )}
    </>
  );
};

const SearchForm = ({ feeds }: { readonly feeds: Feeds }) => {
  const [words, setWords] = useAtom(searchWords);
  const found = useAtomValue(findPodcasts);
  const added = useAtomValue(addTyped);
  const find = useAtomSet(lookUp);
  return (
    <div className="flex flex-col gap-4">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          find(undefined);
        }}
      >
        <Field>
          <FieldLabel htmlFor="podcasts-search">Name</FieldLabel>
          <div className="flex gap-2">
            <Input
              autoComplete="off"
              id="podcasts-search"
              onChange={(event) => {
                setWords(event.target.value);
              }}
              type="search"
              value={words}
            />
            <Button
              // An address typed here would take the place of the one being added.
              disabled={words.trim() === "" || found.waiting || added.waiting}
              type="submit"
            >
              Search
            </Button>
          </div>
          <FieldDescription>
            The name goes to Apple&apos;s public podcast directory. An address
            does not.
          </FieldDescription>
        </Field>
      </form>
      <FoundList feeds={feeds} />
    </div>
  );
};

const AddressForm = ({ feeds }: { readonly feeds: Feeds }) => {
  const given = useAtomValue(typed);
  const [added, addIt] = useAtom(addTyped);
  const problem =
    AsyncResult.isFailure(added) && !added.waiting
      ? failureWords(failureOf(added), stoppedOf(feeds))
      : undefined;
  return (
    <form
      className="flex flex-col gap-4"
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (given.address.trim() !== "") {
          addIt({ anyway: false });
        }
      }}
    >
      <AddressFields busy={added.waiting} mayOpen problem={problem} />
      {AsyncResult.isFailure(added) &&
      !added.waiting &&
      looksFollowed(failureOf(added)) ? (
        <FollowAnyway
          onPress={() => {
            addIt({ anyway: true });
          }}
        />
      ) : null}
      <Button
        className="self-end"
        disabled={added.waiting || given.address.trim() === ""}
        type="submit"
      >
        {added.waiting ? "Reading the feed…" : "Follow"}
      </Button>
    </form>
  );
};

export const AddSheet = ({ feeds }: { readonly feeds: Feeds }) => {
  const [open, setOpen] = useAtom(adding);
  const [byAddress, setByAddress] = useAtom(addressAsked);
  // Kept while the address is put away.
  useAtomMount(typed);
  useAtomMount(searchWords);
  useAtomMount(addTyped);
  useAtomMount(findPodcasts);
  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Add podcast</SheetTitle>
          <SheetDescription>
            Search for it by name, or add it by the address of its feed.
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          <SearchForm feeds={feeds} />
          <Button
            aria-expanded={byAddress !== undefined}
            className="self-start"
            onClick={() => {
              setByAddress(byAddress === undefined ? "asked" : undefined);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Add it by its address
          </Button>
          {/* Always there, so a screen reader says why the text is gone from the search. */}
          <output className="text-sm text-pretty empty:sr-only">
            {byAddress === "moved"
              ? "This looks like an address, so it was not searched for. Add it here. If it is a name, search for it with a space after the dot or colon."
              : ""}
          </output>
          {byAddress === undefined ? null : <AddressForm feeds={feeds} />}
        </div>
      </SheetContent>
    </Sheet>
  );
};
