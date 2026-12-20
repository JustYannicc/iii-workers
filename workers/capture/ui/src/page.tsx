import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardTitle,
  CardHeader,
  CardDescription,
} from "console-blocks/ui/card";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { PageScroll, useAtom, useAtomValue } from "iii-effect-ui/react";
import { Inbox } from "lucide-react";
import { useState } from "react";

import { captures, speech } from "./state.ts";

const History = () => {
  const history = useAtomValue(captures);
  const [result, transcribe] = useAtom(speech);
  const [selected, setSelected] = useState("");
  if (AsyncResult.isFailure(history)) {
    return (
      <p role="alert">
        Could not load captures. Check storage and state in the console.
      </p>
    );
  }
  if (!AsyncResult.isSuccess(history)) {
    return <p>Loading captures…</p>;
  }
  if (history.value.length === 0) {
    return <p>No captures yet.</p>;
  }
  return history.value.map((item) => (
    <Card key={item.id}>
      <CardHeader>
        <CardTitle>
          {item.audio === "wav" ? "Voice recording" : "Text"}
        </CardTitle>
        <CardDescription>
          {item.source} · {new Date(item.createdAt).toLocaleString()}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        {item.text && (
          <p className="break-words whitespace-pre-wrap">{item.text}</p>
        )}
        {item.audio === "wav" && (
          <Button
            disabled={result.waiting}
            onClick={() => {
              setSelected(item.id);
              transcribe({ id: item.id });
            }}
            type="button"
            variant="outline"
          >
            Transcribe with Voice
          </Button>
        )}
        {selected === item.id && (
          <p aria-live="polite" className="text-sm whitespace-pre-wrap">
            {result.waiting && "Transcribing…"}
            {!result.waiting &&
              AsyncResult.isSuccess(result) &&
              result.value.text}
            {!result.waiting &&
              AsyncResult.isFailure(result) &&
              "Could not transcribe. Check Voice and the 10 MiB size limit. The original is saved."}
          </p>
        )}
      </CardContent>
    </Card>
  ));
};

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      title="Captures"
      description="Recent originals saved on this engine"
      icon={<Inbox size={16} />}
      onClose={onRequestClose}
    />
    <PageMain>
      <PageScroll label="Captures">
        <Blocks>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
            <History />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
