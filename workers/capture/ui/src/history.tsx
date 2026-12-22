import { Button } from "console-blocks/ui/button";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { ChevronRight, Mic2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";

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
      data-capture-id={item.id}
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

export const History = ({ empty }: { readonly empty: ReactElement | null }) => {
  const history = useAtomValue(captures);
  const refresh = useAtomRefresh(captures);
  const [selectedId, setSelectedId] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const opener = useRef("");

  useEffect(() => {
    if (!selectedId && opener.current) {
      list.current
        ?.querySelector<HTMLButtonElement>(
          `[data-capture-id="${CSS.escape(opener.current)}"]`
        )
        ?.focus();
      opener.current = "";
    }
  }, [selectedId]);

  const rows = Option.getOrUndefined(AsyncResult.value(history));
  if (selectedId) {
    const preview = rows?.find((item) => item.id === selectedId);
    if (preview) {
      return (
        <CaptureDetail
          id={selectedId}
          key={selectedId}
          onBack={() => {
            setSelectedId("");
            if (preview.audio === "wav") {
              refresh();
            }
          }}
          preview={preview}
        />
      );
    }
  }

  const warning = AsyncResult.isFailure(history) ? (
    <div className="capture-history-error" role="alert">
      <p>
        {rows
          ? "Couldn’t refresh recent captures. Showing the last update."
          : "Could not load recent captures."}{" "}
        {failureOf(history)?.message}
      </p>
      <Button onClick={refresh} type="button" variant="outline">
        Try again
      </Button>
    </div>
  ) : null;
  if (!rows) {
    return (
      warning ?? (
        <output aria-busy="true" className="capture-history-loading">
          Loading recent captures…
        </output>
      )
    );
  }
  if (rows.length === 0) {
    return warning ?? empty;
  }

  return (
    <>
      {warning}
      <ol
        aria-label="Recent captures"
        className="capture-history-list"
        ref={list}
      >
        {rows.map((item) => (
          <HistoryRow
            item={item}
            key={item.id}
            onOpen={() => {
              opener.current = item.id;
              setSelectedId(item.id);
            }}
          />
        ))}
      </ol>
    </>
  );
};
