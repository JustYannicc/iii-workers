import type { Host, PageRenderProps } from "@iii-dev/console-ui";
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { AlertCircle, Inbox as InboxIcon } from "lucide-react";

import { ItemList } from "./inbox-item.tsx";
import { queue, showHistory } from "./state.ts";

type ConsoleHost = Pick<Host, "chat">;

const countLabel = (history: boolean, count: number) => {
  if (history) {
    return "Saved outcomes";
  }
  return count === 1 ? "Waiting item" : "Waiting items";
};

const StockWarning = ({ available }: { readonly available: boolean }) => {
  if (available) {
    return null;
  }
  return (
    <BlockMessage
      className="border-destructive/30 mb-4 rounded-lg border"
      description="The stock harness is unavailable. Agent questions or held calls may be missing from this list."
      icon={<AlertCircle />}
      title="Agent items are unavailable"
      tone="error"
    />
  );
};

export const Page = ({
  host,
  onRequestClose,
}: PageRenderProps & { readonly host: ConsoleHost }) => {
  const result = useAtomValue(queue);
  const refresh = useAtomRefresh(queue);
  const [history, setHistory] = useAtom(showHistory);

  let body;
  if (AsyncResult.isSuccess(result)) {
    const openItems = result.value.items.filter(
      (item) => item.status === "open"
    );
    const closedItems = result.value.items.filter(
      (item) => item.status !== "open"
    );
    const items = history ? closedItems : openItems;
    body = (
      <>
        <StockWarning available={result.value.stockAvailable} />
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div>
            <p className="text-2xl font-semibold tabular-nums">
              {history ? closedItems.length : openItems.length}
            </p>
            <p className="text-muted-foreground text-sm">
              {countLabel(history, items.length)}
            </p>
          </div>
          <Button
            onClick={() => {
              setHistory(!history);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {history
              ? "Back to waiting"
              : `View history (${closedItems.length})`}
          </Button>
        </div>
        <section aria-label={history ? "Saved outcomes" : "Waiting on you"}>
          <ItemList
            empty={
              history
                ? "Answers and expired questions will appear here."
                : "Questions and held calls will appear here."
            }
            host={host}
            items={items}
          />
        </section>
      </>
    );
  } else if (AsyncResult.isFailure(result)) {
    body = (
      <BlockMessage
        action={
          <Button onClick={refresh} size="sm" type="button" variant="outline">
            Try again
          </Button>
        }
        description="Check that the Inbox worker is running, then try again."
        icon={<AlertCircle />}
        title="Couldn’t load the Inbox"
        tone="error"
      />
    );
  } else {
    body = (
      <BlockMessage
        description="Loading questions and held calls."
        icon={<InboxIcon />}
        title="Opening the Inbox"
      />
    );
  }

  return (
    <PageShell>
      <PageHeader
        description="Questions, held calls, and their saved outcomes"
        icon={<InboxIcon size={16} />}
        onClose={onRequestClose}
        title="Inbox"
      />
      <PageMain>
        <PageScroll label="Inbox">
          <Blocks>
            <div className="@container">
              <div className="mx-auto w-full max-w-4xl p-4 @md:p-6">{body}</div>
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
