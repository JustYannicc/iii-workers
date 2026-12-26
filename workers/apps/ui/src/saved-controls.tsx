// What a person can do with an automation they keep: switch it, start it now, take it away.
import { BlockMessage } from "console-blocks/blocks/block-state";
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import { Label } from "console-blocks/ui/label";
import { Switch } from "console-blocks/ui/switch";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomValue, useStanding } from "iii-effect-ui/react";
import { CircleAlert, Play, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import {
  ChangedMeanwhile,
  NoSuchAutomation,
  NotAllowedHere,
  NotStarted,
} from "../../src/page-contracts.ts";
import { lastRunOf } from "./say.ts";
import { removing, savedRows, starting, switching } from "./state.ts";
import type { SavedRow } from "./state.ts";

/** Why something asked for did not happen, for the person who asked. */
export const whyNot = (failure: Error | undefined): string => {
  if (failure instanceof NoSuchAutomation) {
    return "This automation is no longer here.";
  }
  if (failure instanceof ChangedMeanwhile) {
    return "It was changed somewhere else at the same moment. Try again.";
  }
  if (failure instanceof NotAllowedHere) {
    return failure.message;
  }
  if (failure instanceof NotStarted) {
    return failure.reason === "tooMany"
      ? "It started too often within an hour. It may be starting itself."
      : "It already ran for this.";
  }
  return "iii did not answer. Try again.";
};

const Failed = ({ result }: { readonly result: Asked }) =>
  AsyncResult.isFailure(result) && !result.waiting ? (
    <p className="text-destructive text-sm" role="alert">
      {whyNot(failureOf(result))}
    </p>
  ) : null;
type Asked = AsyncResult.AsyncResult<unknown, Error>;

const Remove = ({
  id,
  locked,
  name,
}: {
  readonly id: string;
  readonly locked: boolean;
  readonly name: string;
}) => {
  const [asking, setAsking] = useState(false);
  const [removed, remove] = useAtom(removing(id));
  return (
    <>
      <Button
        disabled={locked}
        onClick={() => {
          setAsking(true);
        }}
        size="sm"
        variant="ghost"
      >
        <Trash2 aria-hidden data-icon="inline-start" />
        Remove
      </Button>
      <Dialog
        description="It stops starting by itself and leaves this list. You can have it back later: ask for it in a chat."
        footer={
          <>
            <Button
              onClick={() => {
                setAsking(false);
              }}
              variant="outline"
            >
              Keep it
            </Button>
            <Button
              disabled={locked || removed.waiting}
              onClick={() => {
                remove({ id });
              }}
              variant="destructive"
            >
              Remove
            </Button>
          </>
        }
        onClose={() => {
          setAsking(false);
        }}
        open={asking}
        title={`Remove ${name}?`}
      >
        <p className="text-muted-foreground">
          A run under way is stopped, also one that waits for your answer. What
          it already did stays done.
        </p>
        <Failed result={removed} />
      </Dialog>
    </>
  );
};

export const SavedControls = ({ row }: { readonly row: SavedRow }) => {
  const { id, leftOut, name, needsEvent, on, startedBy, stoppedBecause } = row;
  const whenOn =
    startedBy === "by hand"
      ? "On: starts when you or a chat run it"
      : "On: starts by itself";
  const whenOff = needsEvent
    ? "Off: does not start"
    : "Off: starts only when you run it";
  const label = useId();
  const [switched, turn] = useAtom(switching(id));
  const [started, start] = useAtom(starting(id));
  // What an earlier visit read may have been changed since: nothing acts on it.
  const locked = useStanding(useAtomValue(savedRows)).kind !== "fresh";
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        {stoppedBecause === undefined ? null : (
          <BlockMessage
            className="py-4"
            description={stoppedBecause}
            icon={<CircleAlert />}
            title="Paused"
          />
        )}
        {leftOut === undefined ? null : (
          <BlockMessage
            className="py-4"
            description="They got no chat of their own. The runs below say which, and why."
            icon={<CircleAlert />}
            title={`${leftOut} left out`}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Switch
              checked={on}
              disabled={locked || switched.waiting}
              id={label}
              onCheckedChange={(isOn) => {
                turn({ id, to: isOn ? "on" : "off" });
              }}
            />
            <Label htmlFor={label}>{on ? whenOn : whenOff}</Label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {needsEvent ? null : (
              <Button
                disabled={locked || started.waiting}
                onClick={() => {
                  start({ id });
                }}
                size="sm"
                variant="outline"
              >
                <Play aria-hidden data-icon="inline-start" />
                Run now
              </Button>
            )}
            <Remove id={id} locked={locked} name={name} />
          </div>
        </div>
        <p className="text-muted-foreground text-sm break-words">
          {lastRunOf(row)}
        </p>
        <Failed result={switched} />
        <Failed result={started} />
      </CardContent>
    </Card>
  );
};
