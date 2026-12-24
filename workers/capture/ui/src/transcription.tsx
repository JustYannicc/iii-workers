import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomRefresh } from "iii-effect-ui/react";
import { useEffect, useState } from "react";

import { isPending } from "../../src/contracts.ts";
import type { TranscriptionStatus } from "../../src/contracts.ts";
import { detail, speech } from "./state.ts";

const messages = {
  queued: "Queued for transcription.",
  running: "Transcribing…",
  waiting:
    "Waiting for the speech model. This recording will retry automatically.",
  retrying: "Transcription will retry automatically.",
  silent: "Transcription failed. Voice returned no speech.",
  unreadable:
    "Transcription failed. Could not read the recording or save the transcript.",
  voice_error: "Transcription failed. Voice could not process this recording.",
  too_large: "Not transcribed yet. Long recordings work now. Try again.",
} satisfies Record<TranscriptionStatus, string>;

export const Transcription = ({
  fresh,
  id,
  status,
}: {
  /** Whether the capture was read in this visit: only then may the button act on it. */
  readonly fresh: boolean;
  readonly id: string;
  readonly status: TranscriptionStatus | undefined;
}) => {
  const [result, submit] = useAtom(speech);
  const [sent, setSent] = useState(false);
  const refresh = useAtomRefresh(detail(id));
  const active = isPending(status);
  const requestLabel = status ? "Retry transcription" : "Transcribe with Voice";
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(refresh, 10_000);
    return () => {
      clearInterval(timer);
    };
  }, [active, refresh]);
  useEffect(() => {
    if (sent && AsyncResult.isSuccess(result) && !result.waiting) {
      refresh();
    }
  }, [sent, result, refresh]);
  const failed = sent && AsyncResult.isFailure(result);
  const message = status ? messages[status] : "No transcript yet.";
  return (
    <section className="capture-detail-section capture-detail-transcribe">
      <h3>Transcript</h3>
      <p aria-live="polite" className="capture-detail-transcription-state">
        {message}
        {failed && " Could not confirm your request. Check again."}
      </p>
      <Button
        disabled={!fresh || result.waiting}
        onClick={() => {
          setSent(true);
          submit({ id, action: active ? "cancel" : "queue" });
        }}
        type="button"
        variant="outline"
      >
        {active ? "Cancel transcription" : requestLabel}
      </Button>
    </section>
  );
};
