import { Button } from "console-blocks/ui/button";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  useAtomRefresh,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";
import { ArrowLeft, AudioLines } from "lucide-react";
import { useEffect, useRef } from "react";

import { CaptureError } from "../../src/contracts.ts";
import type { Preview } from "../../src/contracts.ts";
import { detail, when } from "./state.ts";
import { Transcription } from "./transcription.tsx";

const detailError = (error: Error | undefined) => {
  if (error instanceof CaptureError && error.reason === "too_large") {
    return "This note exceeds the console’s 4 MiB limit. Open it in the device app to read the full text.";
  }
  return "The original could not be loaded. Try again.";
};

export const CaptureDetail = ({
  id,
  preview,
  onBack,
}: {
  readonly id: string;
  readonly preview: Preview;
  readonly onBack: () => void;
}) => {
  const result = useAtomValue(detail(id));
  const refresh = useAtomRefresh(detail(id));
  const { kind } = useStanding(result);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    root.current?.focus();
  }, []);

  const item = Option.getOrUndefined(AsyncResult.value(result));
  if (!item) {
    if (AsyncResult.isFailure(result)) {
      const error = failureOf(result);
      return (
        <section
          aria-labelledby="capture-detail-title"
          className="capture-detail"
          ref={root}
          tabIndex={-1}
        >
          <Button onClick={onBack} type="button" variant="ghost">
            <ArrowLeft aria-hidden="true" size={16} />
            Back to captures
          </Button>
          <div
            aria-live="polite"
            className="capture-detail-message"
            role="alert"
          >
            <h2 id="capture-detail-title">Couldn’t open this capture</h2>
            <p>{detailError(error)}</p>
            <Button onClick={refresh} type="button" variant="outline">
              Try again
            </Button>
          </div>
        </section>
      );
    }
    return (
      <section
        aria-busy="true"
        aria-labelledby="capture-detail-title"
        className="capture-detail"
        ref={root}
        tabIndex={-1}
      >
        <Button onClick={onBack} type="button" variant="ghost">
          <ArrowLeft aria-hidden="true" size={16} />
          Back to captures
        </Button>
        <p
          aria-live="polite"
          className="capture-detail-message"
          id="capture-detail-title"
        >
          Loading full capture…
        </p>
      </section>
    );
  }

  const { transcript = "" } = item;

  return (
    <article
      aria-labelledby="capture-detail-title"
      className="capture-detail"
      ref={root}
      tabIndex={-1}
    >
      <Button onClick={onBack} type="button" variant="ghost">
        <ArrowLeft aria-hidden="true" size={16} />
        Back to captures
      </Button>
      <header className="capture-detail-header">
        <div>
          <h2 id="capture-detail-title">{item.title ?? preview.title}</h2>
          <p>
            {item.source} · {when(item.createdAt)}
          </p>
        </div>
        {item.audio === "wav" ? (
          <AudioLines
            aria-hidden="true"
            className="capture-detail-audio"
            size={16}
          />
        ) : null}
      </header>

      <LastUpdate onRetry={refresh} result={result} />
      {item.text ? (
        <section className="capture-detail-section">
          <h3>{item.audio === "wav" ? "Original text" : "Capture"}</h3>
          <p className="capture-detail-text">{item.text}</p>
        </section>
      ) : null}

      {item.quote === undefined ? null : (
        <section className="capture-detail-section">
          <h3>Marked in another app</h3>
          <blockquote className="capture-detail-text">{item.quote}</blockquote>
        </section>
      )}

      {item.pictureCount === undefined ? null : (
        <p className="capture-detail-transcription-state">
          {item.pictureCount === 1
            ? "A picture belongs to this. This page can’t show it."
            : `${item.pictureCount} pictures belong to this. This page can’t show them.`}
        </p>
      )}

      {transcript ? (
        <section aria-live="polite" className="capture-detail-section">
          <h3>Transcript</h3>
          <p className="capture-detail-text">{transcript}</p>
          {item.cleanupLimitedUntil === undefined ? null : (
            <p className="capture-detail-transcription-state">
              Still as it was heard: the clean-up model’s limit is reached. Next
              try: {when(item.cleanupLimitedUntil)}
            </p>
          )}
        </section>
      ) : null}

      {item.audio === "wav" && !transcript ? (
        <Transcription
          fresh={kind === "fresh"}
          id={id}
          status={item.transcription}
        />
      ) : null}
    </article>
  );
};
