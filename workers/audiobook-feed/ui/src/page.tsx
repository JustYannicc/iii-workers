// The page: every audiobook with a button that puts its feed's address on the clipboard, and, in a
// tab of its own so it is not pressed by accident, the same for one feed with every book. The console
// draws the frame; inside it, Dashboard Blocks from console-blocks, drawn inside `Blocks`. State and
// calls are the atoms in state.ts.
import {
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Input } from "console-blocks/ui/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "console-blocks/ui/tabs";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { CircleAlert, Copy, Headphones } from "lucide-react";

import type { listBooks, Reach } from "../../src/contracts.ts";
import {
  AddressProblem,
  AddressQuestion,
  NewAddress,
} from "./address-panel.tsx";
import { homeId, useAddresses } from "./addresses.ts";
import { BookRow } from "./book-row.tsx";
import { arranged, ORDERS } from "./books.ts";
import { books, EVERY_BOOK, order, said, search } from "./state.ts";

type Library = typeof listBooks.output.Type;

/** What to do first when an address made now would not reach the person's podcast app. */
const REACH: Readonly<
  Record<Reach, { readonly text: string; readonly title: string } | undefined>
> = {
  nowhere: {
    text: "The private address in this page’s settings looks like a public one, so no feed opens. Change it to one only your own devices reach.",
    title: "The feeds are off",
  },
  private_network: undefined,
  this_machine: {
    text: "Set the private address in this page’s settings: the address your phone reaches iii at. Until then an address you copy works only on the computer iii runs on.",
    title: "Your phone can’t open these feeds yet",
  },
};

const ReachNote = ({ reach }: { readonly reach: Reach }) => {
  const note = REACH[reach];
  return note === undefined ? null : (
    <div className="flex items-start gap-3 rounded-xl border p-4 text-sm">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium">{note.title}</p>
        <p className="text-muted-foreground text-pretty">{note.text}</p>
      </div>
    </div>
  );
};

const Books = ({ library }: { readonly library: Library }) => {
  const [text, setText] = useAtom(search);
  const [by, setBy] = useAtom(order);
  const { books: all, reach } = library;
  if (all.length === 0) {
    return (
      <BlockMessage
        description="Books from your Audible account show up here once they are copied. Which ones are copied is in this page’s settings."
        icon={<Headphones />}
        title="No audiobooks yet"
      />
    );
  }
  const shown = arranged(all, text, by);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search by title or author"
          autoComplete="off"
          className="min-w-0 flex-1 basis-56"
          onChange={(event) => {
            setText(event.target.value);
          }}
          placeholder="Search by title or author"
          type="search"
          value={text}
        />
        {/* Two buttons, not a menu: what a menu brings along makes the page a fifth heavier. */}
        <fieldset
          aria-label="Order of the books"
          className="m-0 flex min-w-0 gap-1 border-0 p-0"
        >
          {ORDERS.map(({ label, value }) => (
            <Button
              aria-pressed={value === by}
              key={value}
              onClick={() => {
                setBy(value);
              }}
              size="sm"
              variant={value === by ? "secondary" : "ghost"}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      </div>
      <output className="text-muted-foreground mt-3 block text-sm">
        {shown.length === all.length
          ? `${all.length} ${all.length === 1 ? "book" : "books"}`
          : `${shown.length} of ${all.length} books`}
      </output>
      {shown.length === 0 ? (
        <BlockMessage
          action={
            <Button
              onClick={() => {
                setText("");
              }}
              size="sm"
              variant="outline"
            >
              Show all books
            </Button>
          }
          description="Try fewer words, or only the author’s last name."
          title="No book matches"
        />
      ) : (
        <ul className="flex flex-col">
          {shown.map((book) => (
            <BookRow
              book={book}
              canOpen={reach !== "nowhere"}
              key={book.asin}
            />
          ))}
        </ul>
      )}
    </>
  );
};

/** One feed with every book: always asked first, since its address opens all of them. */
const EveryBook = ({ library }: { readonly library: Library }) => {
  const { ask, busy } = useAddresses();
  const { library_token, reach } = library;
  const hasAddress = library_token.has_token;
  return (
    <div
      className="flex flex-col gap-3 outline-none"
      id={homeId(EVERY_BOOK)}
      tabIndex={-1}
    >
      <p className="text-sm text-pretty">
        One address for all your books. Your podcast app lists every ready book
        under it, newest first, and new ones as they are added.
      </p>
      <p className="text-muted-foreground text-sm text-pretty">
        {hasAddress
          ? "It has an address. An address is shown only once, so if you lost it, replace it."
          : "It has no address yet."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="aria-disabled:opacity-50"
          data-main-button
          disabled={busy || reach === "nowhere"}
          focusableWhenDisabled
          onClick={() => {
            ask(hasAddress ? "replace" : "first", EVERY_BOOK);
          }}
          size="sm"
          variant="outline"
        >
          {hasAddress ? null : <Copy aria-hidden />}
          {hasAddress ? "Replace address" : "Copy address"}
        </Button>
        {hasAddress ? (
          <Button
            className="aria-disabled:opacity-50"
            data-close-button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              ask("close", EVERY_BOOK);
            }}
            size="sm"
            variant="ghost"
          >
            Close address
          </Button>
        ) : null}
      </div>
      {reach === "nowhere" ? null : <NewAddress feed={EVERY_BOOK} />}
      <AddressProblem feed={EVERY_BOOK} />
    </div>
  );
};

/** The books as last read; why they can't be read, when they can't. */
const Content = () => {
  const result = useAtomValue(books);
  const refresh = useAtomRefresh(books);
  const library = Option.getOrUndefined(AsyncResult.value(result));
  const isFailed = AsyncResult.isFailure(result);
  if (library === undefined) {
    return isFailed ? (
      <BlockMessage
        action={
          <Button onClick={refresh} size="sm" variant="outline">
            Try again
          </Button>
        }
        description="iii didn’t answer. The audiobook feed may be starting or stopped."
        icon={<CircleAlert />}
        title="Your books couldn’t be read"
        tone="error"
      />
    ) : (
      <BlockStateProvider state="loading">
        <BlockStateRows rows={6} />
      </BlockStateProvider>
    );
  }
  return (
    <>
      {isFailed ? (
        <p className="text-destructive text-sm text-pretty" role="alert">
          iii didn’t answer, so this is the list as it was last read.
        </p>
      ) : null}
      <ReachNote reach={library.reach} />
      <Tabs defaultValue="books">
        <TabsList>
          <TabsTrigger value="books">Books</TabsTrigger>
          <TabsTrigger value="all">All in one feed</TabsTrigger>
        </TabsList>
        <TabsContent className="mt-2" value="books">
          <Books library={library} />
        </TabsContent>
        <TabsContent className="mt-2" value="all">
          <EveryBook library={library} />
        </TabsContent>
      </Tabs>
      <AddressQuestion />
    </>
  );
};

/** Says what a button did: there from the start, since one added with its text is often not read. */
const Said = () => <LiveRegion announcement={useAtomValue(said) ?? null} />;

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      description="Your audiobooks, for your podcast app"
      icon={<Headphones size={16} />}
      onClose={onRequestClose}
      title="Audiobooks"
    />
    <PageMain>
      <PageScroll label="Audiobooks">
        <Blocks>
          <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Listen in your podcast app</h2>
                </CardTitle>
                <CardDescription>
                  Copy a book’s address, then paste it in your podcast app where
                  you add a podcast by its address.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Content />
              </CardContent>
            </Card>
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
    <Said />
  </PageShell>
);
