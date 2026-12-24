// One book: what it is, how it stands, and the buttons for its address.
import { StatusLabel } from "console-blocks/blocks/status-label";
import { Button } from "console-blocks/ui/button";
import { Copy } from "lucide-react";

import { AddressProblem, NewAddress } from "./address-panel.tsx";
import { homeId, useAddresses } from "./addresses.ts";
import { detailsOf, STATUS } from "./books.ts";
import type { Listed } from "./books.ts";

export const BookRow = ({
  book,
  canOpen,
}: {
  readonly book: Listed;
  /** Whether an address made now would open at all. */
  readonly canOpen: boolean;
}) => {
  const { ask, busy, copy } = useAddresses();
  const { asin, has_token: hasAddress, reason, status, title } = book;
  const feed = { asin, title };
  const { label, tone } = STATUS[status];
  const details = detailsOf(book);
  return (
    <li
      className="flex flex-col gap-2 border-b py-3 outline-none last:border-b-0"
      id={homeId(feed)}
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-medium break-words">{title}</span>
            <StatusLabel tone={tone}>{label}</StatusLabel>
          </div>
          {details === "" ? null : (
            <span className="text-muted-foreground text-sm text-pretty break-words">
              {details}
            </span>
          )}
          {status === "failed" && reason !== undefined ? (
            <span className="text-sm text-pretty break-words">
              {`Not copied: ${reason}.`}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasAddress ? (
            <Button
              aria-label={`Close the address of ${title}`}
              className="aria-disabled:opacity-50"
              data-close-button
              disabled={busy}
              focusableWhenDisabled
              onClick={() => {
                ask("close", feed);
              }}
              size="sm"
              variant="ghost"
            >
              Close address
            </Button>
          ) : null}
          {status === "ready" ? (
            <Button
              aria-label={
                hasAddress
                  ? `Replace the address of ${title}`
                  : `Copy an address for ${title}`
              }
              className="aria-disabled:opacity-50"
              data-main-button
              disabled={busy || !canOpen}
              focusableWhenDisabled
              onClick={(event) => {
                if (hasAddress) {
                  ask("replace", feed);
                } else {
                  void copy(feed, false, event.currentTarget);
                }
              }}
              size="sm"
              variant="outline"
            >
              {hasAddress ? null : <Copy aria-hidden />}
              {hasAddress ? "Replace address" : "Copy address"}
            </Button>
          ) : null}
        </div>
      </div>
      {/* Hidden while it opens nothing: the book taken out or copied again, or the feeds off. */}
      {status === "ready" && canOpen ? <NewAddress feed={feed} /> : null}
      <AddressProblem feed={feed} />
    </li>
  );
};
