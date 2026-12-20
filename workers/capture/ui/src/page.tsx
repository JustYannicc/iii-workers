import {
  EmptyState,
  PageHeader,
  PageMain,
  PageShell,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { PageScroll, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { ChevronRight, Inbox, Mic2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Preview } from "../../src/contracts.ts";
import { CaptureDetail } from "./detail.tsx";
import { captures, when } from "./state.ts";

const previewText = (item: Preview) => {
  if (item.text.trim()) {
    return item.text;
  }
  return item.audio === "wav"
    ? "Voice recording · transcript not available"
    : "No text in this capture";
};

const HistoryRow = ({
  item,
  onOpen,
}: {
  readonly item: Preview;
  readonly onOpen: () => void;
}) => (
  <li>
    <button
      aria-label={`Open capture: ${item.title}${item.truncated ? ". Preview is shortened" : ""}`}
      className="capture-history-row"
      id={`capture-${item.id}`}
      onClick={onOpen}
      type="button"
    >
      <span className="capture-history-row-heading">
        <span className="capture-history-title">{item.title}</span>
        {item.audio === "wav" ? (
          <Mic2 aria-hidden="true" className="capture-history-kind" size={16} />
        ) : null}
      </span>
      <span className="capture-history-preview">{previewText(item)}</span>
      <span className="capture-history-row-footer">
        <span>
          {item.source} · {when(item.createdAt)}
        </span>
        <span className="capture-history-open">
          {item.truncated ? "Preview" : "Open"}
          <ChevronRight aria-hidden="true" size={16} />
        </span>
      </span>
    </button>
  </li>
);

const History = () => {
  const history = useAtomValue(captures);
  const refresh = useAtomRefresh(captures);
  const [selectedId, setSelectedId] = useState("");
  const opener = useRef("");

  useEffect(() => {
    if (!selectedId && opener.current) {
      document
        .querySelector<HTMLButtonElement>(`#${CSS.escape(opener.current)}`)
        ?.focus();
      opener.current = "";
    }
  }, [selectedId]);

  if (selectedId) {
    const preview = AsyncResult.isSuccess(history)
      ? history.value.find((item) => item.id === selectedId)
      : undefined;
    if (preview) {
      return (
        <CaptureDetail
          id={selectedId}
          key={selectedId}
          onBack={() => {
            setSelectedId("");
          }}
          preview={preview}
        />
      );
    }
  }

  if (AsyncResult.isFailure(history)) {
    const error = failureOf(history);
    return (
      <div className="capture-history-error" role="alert">
        <p>Could not load recent captures. {error?.message}</p>
        <Button onClick={refresh} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  if (!AsyncResult.isSuccess(history)) {
    return (
      <output aria-busy="true" className="capture-history-loading">
        Loading recent captures…
      </output>
    );
  }
  if (history.value.length === 0) {
    return (
      <EmptyState
        description="Captures you save from any device will appear here."
        title="No captures yet"
      />
    );
  }

  return (
    <ol aria-label="Recent captures" className="capture-history-list">
      {history.value.map((item) => (
        <HistoryRow
          item={item}
          key={item.id}
          onOpen={() => {
            opener.current = `capture-${item.id}`;
            setSelectedId(item.id);
          }}
        />
      ))}
    </ol>
  );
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
          <div className="capture-history-content">
            <History />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
