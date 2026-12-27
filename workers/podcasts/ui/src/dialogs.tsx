// The dialogs: another address for a podcast, deleting one for good, and importing a list from
// another podcast app.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { useId } from "react";

import type { Feed } from "../../src/own.contracts.ts";
import { AddressFields, OpenToAll, Problem } from "./bits.tsx";
import { allFree, importFile, importShown } from "./import-state.ts";
import { asked, deleteFeed, moveTyped, typed } from "./state.ts";
import { failureWords, importFailureWords, importWords } from "./words.ts";

interface AboutFeed {
  /** Whether the list was read on this visit: only then is anything changed on its word. */
  readonly current: boolean;
  readonly feed: typeof Feed.Type;
}

/** Why the button is locked, while it is for that. */
const NotCurrent = ({ current }: Pick<AboutFeed, "current">) => (
  <output className="text-muted-foreground block text-sm text-pretty empty:sr-only">
    {current
      ? ""
      : "Your list could not be read just now. This waits until it is."}
  </output>
);

const MoveDialog = ({ current, feed }: AboutFeed) => {
  const id = useId();
  const [, ask] = useAtom(asked);
  const given = useAtomValue(typed);
  const [moved, moveIt] = useAtom(moveTyped);
  const close = () => {
    ask(undefined);
  };
  return (
    <Dialog
      description={`${feed.title} is read from the new address from now on. Its episodes and where you are in them stay.`}
      footer={
        <>
          <Button onClick={close} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={moved.waiting || !current || given.address.trim() === ""}
            form={id}
            type="submit"
          >
            {moved.waiting ? "Reading the feed…" : "Change address"}
          </Button>
        </>
      }
      onClose={close}
      open
      title="Change address"
    >
      <form
        id={id}
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          if (given.address.trim() !== "") {
            moveIt({ id: feed.id });
          }
        }}
      >
        <AddressFields
          busy={moved.waiting}
          mayOpen={!feed.private}
          problem={
            AsyncResult.isFailure(moved) && !moved.waiting
              ? failureWords(failureOf(moved))
              : undefined
          }
        />
      </form>
      <NotCurrent current={current} />
    </Dialog>
  );
};

const DeleteDialog = ({ current, feed }: AboutFeed) => {
  const [, ask] = useAtom(asked);
  const [deleted, deleteIt] = useAtom(deleteFeed);
  const close = () => {
    ask(undefined);
  };
  return (
    <Dialog
      description="Its episodes, any copies of them and where you are in them go for good. This cannot be undone."
      footer={
        <>
          <Button onClick={close} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={deleted.waiting || !current}
            onClick={() => {
              deleteIt({ id: feed.id, title: feed.title });
            }}
            type="button"
            variant="destructive"
          >
            {deleted.waiting ? "Deleting…" : "Delete"}
          </Button>
        </>
      }
      onClose={close}
      open
      title={`Delete ${feed.title}?`}
    >
      {feed.followed ? (
        <p className="text-muted-foreground text-sm text-pretty">
          To stop following it and keep its episodes, choose Unfollow instead.
        </p>
      ) : null}
      {AsyncResult.isFailure(deleted) && !deleted.waiting ? (
        <Problem words={failureWords(failureOf(deleted))} />
      ) : null}
      <NotCurrent current={current} />
    </Dialog>
  );
};

/** The dialog the person asked for from a podcast's sheet. */
export const AskedDialog = ({ current }: Pick<AboutFeed, "current">) => {
  const what = useAtomValue(asked);
  if (what === undefined) {
    return null;
  }
  return what.what === "move" ? (
    <MoveDialog current={current} feed={what.feed} />
  ) : (
    <DeleteDialog current={current} feed={what.feed} />
  );
};

const FILE = "opml";

export const ImportDialog = () => {
  const id = useId();
  const [open, setOpen] = useAtom(importShown);
  const [imported, importIt] = useAtom(importFile);
  const [free, setFree] = useAtom(allFree);
  const failed = AsyncResult.isFailure(imported) && !imported.waiting;
  const done = AsyncResult.isSuccess(imported) && !imported.waiting;
  return (
    <Dialog
      description="Other podcast apps can export your subscriptions as an OPML file. Pick that file to follow everything in it."
      footer={
        <>
          <Button
            onClick={() => {
              setOpen(false);
            }}
            type="button"
            variant="outline"
          >
            {done ? "Done" : "Cancel"}
          </Button>
          {done ? null : (
            <Button disabled={imported.waiting} form={id} type="submit">
              {imported.waiting ? "Importing…" : "Import"}
            </Button>
          )}
        </>
      }
      onClose={() => {
        setOpen(false);
      }}
      open={open}
      title="Import podcasts"
    >
      <form
        className="flex flex-col gap-4"
        id={id}
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          const file = new FormData(event.currentTarget).get(FILE);
          if (file instanceof File && file.name !== "") {
            importIt({ file, open: free });
          }
        }}
      >
        <Field data-invalid={failed}>
          <FieldLabel htmlFor={`${id}-file`}>File</FieldLabel>
          <Input
            accept=".opml,.xml,text/xml,application/xml,text/x-opml"
            aria-describedby={failed ? `${id}-problem` : undefined}
            aria-invalid={failed}
            disabled={imported.waiting}
            id={`${id}-file`}
            name={FILE}
            required
            type="file"
          />
          {failed ? (
            <FieldError id={`${id}-problem`}>
              {importFailureWords(failureOf(imported))}
            </FieldError>
          ) : null}
        </Field>
        <OpenToAll
          about="Leave this off and all of them are kept private: their addresses, links and pictures stay hidden. You can change each one later."
          busy={imported.waiting}
          checked={free}
          label="These are all free podcasts"
          onChange={setFree}
        />
      </form>
      {/* Always there, so a screen reader announces the counts when they arrive. */}
      <output className="flex flex-col gap-1 text-sm">
        {done
          ? importWords(imported.value).map((sentence) => (
              <span key={sentence}>{sentence}</span>
            ))
          : null}
      </output>
    </Dialog>
  );
};
