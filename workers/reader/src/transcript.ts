// A transcript as text: the timed segments signalbox-media answers with, as paragraphs, with
// the time at the start of each when asked.
import type { Segment } from "signalbox-media/contracts";

const pad = (value: number) => String(value).padStart(2, "0");

/** A time as m:ss, or h:mm:ss from an hour on. */
export const clock = (at: number): string => {
  const whole = Math.max(0, Math.floor(at));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(whole % 60)}`
    : `${minutes}:${pad(whole % 60)}`;
};

interface Paragraph {
  readonly start: number;
  readonly text: string;
}

/**
 * Segments as paragraphs: a new one after a pause, or at a sentence end once it is long enough,
 * so an hour of captions is not one block.
 */
export const paragraphs = (segments: readonly Segment[]): Paragraph[] => {
  const made: Paragraph[] = [];
  let open: { start: number; parts: string[]; length: number } | undefined;
  let lastEnd = 0;
  for (const segment of segments) {
    const pause = segment.start - lastEnd;
    const sentenceEnd = /[.!?…]["')\]]?$/u.test(open?.parts.at(-1) ?? "");
    if (
      open !== undefined &&
      (pause >= 2.5 || (open.length > 500 && sentenceEnd) || open.length > 1000)
    ) {
      made.push({ start: open.start, text: open.parts.join(" ") });
      open = undefined;
    }
    open ??= { length: 0, parts: [], start: segment.start };
    open.parts.push(segment.text);
    open.length += segment.text.length + 1;
    lastEnd = segment.end;
  }
  if (open !== undefined) {
    made.push({ start: open.start, text: open.parts.join(" ") });
  }
  return made;
};

/** The transcript as plain text and with the time at the start of each paragraph. */
export const transcript = (
  segments: readonly Segment[]
): { readonly text: string; readonly timedText: string } => {
  const parts = paragraphs(segments);
  return {
    text: parts.map((part) => part.text).join("\n\n"),
    timedText: parts
      .map((part) => `[${clock(part.start)}] ${part.text}`)
      .join("\n\n"),
  };
};
