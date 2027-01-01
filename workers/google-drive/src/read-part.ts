// Both sources of file text use the same boundaries even when only one has a warning.
import { AnswerTooLarge } from "connect/service";
import { Effect } from "effect";
import { bytesOf, fitting, MOST_BYTES } from "google-suite/answer-size";

import type { readFile } from "./contracts.ts";
import { note, SPREADSHEET } from "./drive.ts";
import { service } from "./service.ts";

type Read = typeof readFile.output.Type;
export type Whole = Omit<Read, "truncated" | "next_char">;

const INCOMPLETE = "Google may leave out text from large files.";
const SHEETS =
  "Later tabs may be missing. google-sheets::spreadsheets::get lists the tabs and google-sheets::values::get reads any of them.";

export const warningFor = (mimeType: string) =>
  mimeType === SPREADSHEET ? `${INCOMPLETE} ${SHEETS}` : INCOMPLETE;

/** UTF-16 units the character at `at` takes: two beyond the first plane, such as an emoji. */
const widthAt = (text: string, at: number) =>
  (text.codePointAt(at) ?? 0) > 0xff_ff ? 2 : 1;

// Reserve the larger ending, including the longest possible cursor. JSON escaping and
// multi-byte characters count against the same budget on either way.
export const partOf = (whole: Whole, start: number, most: number) =>
  Effect.gen(function* part() {
    const { text, ...details } = whole;
    const from = Math.min(start, text.length);
    const rest = text.slice(from);
    const overhead = bytesOf(
      JSON.stringify({
        ...details,
        blanked: true,
        format: "markdown",
        left_out: warningFor(SPREADSHEET),
        next_char: Number.MAX_SAFE_INTEGER,
        truncated: false,
      })
    );
    const room = MOST_BYTES - overhead - ',"text":'.length - 1;
    const length = fitting(rest, Math.max(most, widthAt(rest, 0)), room);
    if (room < 2 || (length === 0 && rest.length !== 0)) {
      return yield* new AnswerTooLarge({
        bytes: bytesOf(
          JSON.stringify({ ...whole, truncated: false, next_char: null })
        ),
        most: MOST_BYTES,
        service: service.id,
      });
    }
    const end = from + length;
    const truncated = end < text.length;
    yield* note({
      file: {
        chars: text.length,
        file_changed: whole.blanked === true,
        from,
        truncated,
      },
    });
    return {
      ...details,
      text: rest.slice(0, length),
      next_char: truncated ? end : null,
      truncated,
    };
  });
