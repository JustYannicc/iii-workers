import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { ArrowLeft, AudioLines } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CaptureError } from "../../src/contracts.ts";
import type { Preview } from "../../src/contracts.ts";
import { detail, speech, when } from "./state.ts";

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
  const [speechResult, transcribe] = useAtom(speech);
  const [requestedId, setRequestedId] = useState("");
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    root.current?.focus();
  }, []);

  if (!AsyncResult.isSuccess(result)) {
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

  const item = result.value;
  const { transcript = "" } = item;
  const transcribing = requestedId === id && speechResult.waiting;
  const failed = requestedId === id && AsyncResult.isFailure(speechResult);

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

      {item.text ? (
        <section className="capture-detail-section">
          <h3>{item.audio === "wav" ? "Original text" : "Capture"}</h3>
          <p className="capture-detail-text">{item.text}</p>
        </section>
      ) : null}

      {transcript ? (
        <section aria-live="polite" className="capture-detail-section">
          <h3>Transcript</h3>
          <p className="capture-detail-text">{transcript}</p>
        </section>
      ) : null}

      {item.audio === "wav" && !transcript ? (
        <section className="capture-detail-section capture-detail-transcribe">
          <h3>Transcript</h3>
          <p aria-live="polite" className="capture-detail-transcription-state">
            {transcribing && "Transcribing…"}
            {!transcribing &&
              failed &&
              "Could not transcribe. Check Voice and the 10 MiB size limit. The original is saved."}
            {!transcribing && !failed && "No transcript yet."}
          </p>
          <Button
            disabled={speechResult.waiting}
            onClick={() => {
              setRequestedId(id);
              transcribe({ id });
            }}
            type="button"
            variant="outline"
          >
            Transcribe with Voice
          </Button>
        </section>
      ) : null}
    </article>
  );
};
