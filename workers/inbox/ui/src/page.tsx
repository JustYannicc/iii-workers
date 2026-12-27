import type { Host, PageRenderProps } from "@iii-dev/console-ui";
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
  useUnsaved,
} from "iii-effect-ui/react";
import { AlertCircle, Inbox as InboxIcon } from "lucide-react";

import { unsent } from "./answer-draft.ts";
import { ItemList } from "./inbox-item.tsx";
import { emptyStateFor, errorStateFor } from "./list-state.ts";
import { Notices } from "./notices.tsx";
import { drafts, queue, showHistory } from "./state.ts";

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
      description="Inbox couldn’t load all questions and held calls. Check chat for items that may be missing."
      icon={<AlertCircle />}
      title="Some agent items may be missing"
      tone="error"
    />
  );
};

export const Page = ({
  host,
  onRequestClose,
  setDirty,
}: PageRenderProps & { readonly host: ConsoleHost }) => {
  // Reading the drafts here keeps them while the history view hides the question forms.
  const draftMap = useAtomValue(drafts);
  const result = useAtomValue(queue);
  const refresh = useAtomRefresh(queue);
  const [wantsHistory, setHistory] = useAtom(showHistory);

  const last = Option.getOrUndefined(AsyncResult.value(result));
  useUnsaved(setDirty, unsent(draftMap, last));
  let body;
  if (last !== undefined) {
    const openItems = last.items.filter((item) => item.status === "open");
    const closedItems = last.items.filter((item) => item.status !== "open");
    const onlyChats = last.onlyChats === true;
    // There is no history of chats, and no way back from it without the button.
    const history = wantsHistory && !onlyChats;
    const items = history ? closedItems : openItems;
    const empty = emptyStateFor(last.stockAvailable, history, onlyChats);
    body = (
      <>
        <StockWarning available={last.stockAvailable} />
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div>
            <p className="text-2xl font-semibold tabular-nums">
              {history ? closedItems.length : openItems.length}
            </p>
            <p className="text-muted-foreground text-sm">
              {countLabel(history, items.length)}
            </p>
          </div>
          {onlyChats ? (
            <p className="text-muted-foreground text-sm">
              Questions from automations are not shown here.
            </p>
          ) : (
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
          )}
        </div>
        <section aria-label={history ? "Saved outcomes" : "Waiting on you"}>
          <ItemList
            empty={empty.description}
            emptyTitle={empty.title}
            host={host}
            items={items}
          />
        </section>
      </>
    );
  } else if (AsyncResult.isFailure(result)) {
    const error = failureOf(result);
    const state = errorStateFor(error);
    body = (
      <BlockMessage
        action={
          <Button onClick={refresh} size="sm" type="button" variant="outline">
            Try again
          </Button>
        }
        description={state.description}
        icon={<AlertCircle />}
        title={state.title}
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
        description="Questions, held calls, and what iii told you"
        icon={<InboxIcon size={16} />}
        onClose={onRequestClose}
        title="Inbox"
      />
      <PageMain>
        <PageScroll label="Inbox">
          <LastUpdate onRetry={refresh} result={result} />
          <Blocks>
            <div className="@container">
              <div className="mx-auto w-full max-w-4xl p-4 @md:p-6">
                <Notices />
                {body}
              </div>
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
