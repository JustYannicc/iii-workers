// A saved automation's latest runs: how each stands, when it started, why it failed, its chat.
import {
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { blockState } from "console-blocks/state";
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { LastUpdate, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { MessageSquare, RefreshCw } from "lucide-react";

import { RUN_STATES, timeOf } from "./say.ts";
import { savedView } from "./state.ts";
import type { Run } from "./state.ts";

/** Opens a conversation by its id; absent where the console cannot. */
export type OpenChat = ((sessionId: string) => void) | undefined;

const toneOf = (state: Run["state"]) => {
  if (state === "failed") {
    return "destructive";
  }
  return state === "waitingForYou" ? "default" : "secondary";
};

const RunRow = ({
  openChat,
  run,
}: {
  readonly openChat: OpenChat;
  readonly run: Run;
}) => {
  const { chat } = run;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2.5 text-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant={toneOf(run.state)}>{RUN_STATES[run.state]}</Badge>
          <time dateTime={new Date(run.startedAt).toISOString()}>
            {timeOf(run.startedAt)}
          </time>
        </span>
        {run.why === undefined ? null : (
          <span className="text-muted-foreground break-words">{run.why}</span>
        )}
      </div>
      {openChat === undefined || chat === undefined ? null : (
        <Button
          onClick={() => {
            openChat(chat);
          }}
          size="sm"
          variant="ghost"
        >
          <MessageSquare aria-hidden data-icon="inline-start" />
          Open chat
          <span className="sr-only">
            {" "}
            of the run of {timeOf(run.startedAt)}
          </span>
        </Button>
      )}
    </li>
  );
};

export const RunsPart = ({
  id,
  openChat,
}: {
  readonly id: string;
  readonly openChat: OpenChat;
}) => {
  const result = useAtomValue(savedView(id));
  const refresh = useAtomRefresh(savedView(id));
  const saved = Option.getOrUndefined(AsyncResult.value(result));
  const runs = saved?.runs;
  const { errorMessage, status } = blockState(
    result,
    () => "iii did not answer. Refresh to try again."
  );
  const isEmpty = runs === undefined || runs.length === 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3>
            Latest runs
            {saved !== undefined && saved.runsLeft > 0
              ? ` (${saved.runsLeft} older)`
              : ""}
          </h3>
        </CardTitle>
        <CardAction>
          <Button
            disabled={result.waiting}
            onClick={refresh}
            size="sm"
            variant="ghost"
          >
            <RefreshCw aria-hidden data-icon="inline-start" />
            Refresh
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <LastUpdate onRetry={refresh} result={result} />
        {isEmpty ? (
          <BlockStateProvider
            errorMessage={errorMessage}
            state={status ?? "empty"}
          >
            <BlockStateRows emptyMessage="It has not run yet." rows={3} />
          </BlockStateProvider>
        ) : (
          <ul className="-my-2.5 flex flex-col divide-y">
            {runs.map((run) => (
              <RunRow
                key={run.run ?? run.startedAt}
                openChat={openChat}
                run={run}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
};
