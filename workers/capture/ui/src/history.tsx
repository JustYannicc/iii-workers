import { Button } from "console-blocks/ui/button";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { LastUpdate, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { ChevronRight, Mic2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";

import { nearlyFull, storageAdvice } from "../../src/capacity.ts";
import { cursorOf, RECENT_LIMIT } from "../../src/contracts.ts";
import type { Preview } from "../../src/contracts.ts";
import { CaptureDetail } from "./detail.tsx";
import { capacity, captures, olderThan, when } from "./state.ts";

const StorageWarning = () => {
  const result = useAtomValue(capacity);
  const usage = Option.getOrUndefined(AsyncResult.value(result))?.storage;
  if (!usage || !nearlyFull(usage.usedBytes, usage.maxBytes)) {
    return null;
  }
  return (
    <output className="capture-history-warning">
      <strong>
        Capture storage is{" "}
        {usage.usedBytes >= usage.maxBytes ? "full" : "nearly full"}.
      </strong>{" "}
      {storageAdvice}
    </output>
  );
};

const previewText = (item: Preview) => {
  if (item.quote !== undefined && item.text === "…") {
    return `“${item.quote}”`;
  }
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

const Rows = ({
  items,
  label,
  onOpen,
}: {
  readonly items: readonly Preview[];
  readonly label: string;
  readonly onOpen: (item: Preview) => void;
}) => (
  <ol aria-label={label} className="capture-history-list">
    {items.map((item) => (
      <HistoryRow
        item={item}
        key={item.id}
        onOpen={() => {
          onOpen(item);
        }}
      />
    ))}
  </ol>
);

/** Older captures, a page at a time: this one, then the next while `pages` asks for it. */
const Older = ({
  before,
  onMore,
  onOpen,
  pages,
}: {
  readonly before: string;
  readonly onMore: () => void;
  readonly onOpen: (item: Preview) => void;
  readonly pages: number;
}) => {
  const atom = olderThan(before);
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const page = Option.getOrUndefined(AsyncResult.value(result));
  if (!page) {
    return AsyncResult.isFailure(result) ? (
      <div className="capture-history-error" role="alert">
        <p>Could not load older captures. {failureOf(result)?.message}</p>
        <Button onClick={refresh} type="button" variant="outline">
          Try again
        </Button>
      </div>
    ) : (
      <output aria-busy="true" className="capture-history-loading">
        Loading older captures…
      </output>
    );
  }
  return (
    <>
      <LastUpdate onRetry={refresh} result={result} />
      {page.items.length === 0 ? null : (
        <Rows items={page.items} label="Older captures" onOpen={onOpen} />
      )}
      {page.next === null ? (
        <p className="capture-history-end">No older captures</p>
      ) : (
        <More
          before={page.next}
          onMore={onMore}
          onOpen={onOpen}
          pages={pages}
        />
      )}
    </>
  );
};

const More = ({
  before,
  onMore,
  onOpen,
  pages,
}: Parameters<typeof Older>[0]): ReactElement =>
  pages > 0 ? (
    <Older before={before} onMore={onMore} onOpen={onOpen} pages={pages - 1} />
  ) : (
    <Button onClick={onMore} type="button" variant="outline">
      Show older captures
    </Button>
  );

export const History = ({ empty }: { readonly empty: ReactElement | null }) => {
  const history = useAtomValue(captures);
  const refresh = useAtomRefresh(captures);
  const [selected, setSelected] = useState<Preview>();
  const [olderPages, setOlderPages] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef("");

  useEffect(() => {
    if (!selected && opener.current) {
      list.current
        ?.querySelector<HTMLButtonElement>(
          `[data-capture-id="${CSS.escape(opener.current)}"]`
        )
        ?.focus();
      opener.current = "";
    }
  }, [selected]);

  const rows = Option.getOrUndefined(AsyncResult.value(history));
  if (selected) {
    const { id } = selected;
    return (
      <CaptureDetail
        id={id}
        key={id}
        onBack={() => {
          setSelected(undefined);
          if (selected.audio === "wav") {
            refresh();
          }
        }}
        preview={rows?.find((item) => item.id === id) ?? selected}
      />
    );
  }

  if (!rows) {
    return AsyncResult.isFailure(history) ? (
      <div className="capture-history-error" role="alert">
        <p>Could not load recent captures. {failureOf(history)?.message}</p>
        <Button onClick={refresh} type="button" variant="outline">
          Try again
        </Button>
      </div>
    ) : (
      <output aria-busy="true" className="capture-history-loading">
        Loading recent captures…
      </output>
    );
  }
  const age = <LastUpdate onRetry={refresh} result={history} />;
  if (rows.length === 0) {
    return (
      <>
        {age}
        {empty}
      </>
    );
  }

  const openCapture = (item: Preview) => {
    opener.current = item.id;
    setSelected(item);
  };
  const last = rows.length < RECENT_LIMIT ? undefined : rows.at(-1);
  return (
    <>
      {age}
      <StorageWarning />
      <div className="capture-history-pages" ref={list}>
        <Rows items={rows} label="Recent captures" onOpen={openCapture} />
        {last === undefined ? null : (
          <>
            <p className="capture-history-end">
              These are the {RECENT_LIMIT} newest captures
            </p>
            <More
              before={cursorOf(last)}
              onMore={() => {
                setOlderPages((pages) => pages + 1);
              }}
              onOpen={openCapture}
              pages={olderPages}
            />
          </>
        )}
      </div>
    </>
  );
};
