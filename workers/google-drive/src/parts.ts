// Part of a file stored in Drive: the bytes a range asks for, sent as a Range header, and the
// answer held to exactly that span. Drive answers a range with 206 and Content-Range
// (https://developers.google.com/workspace/drive/api/guides/manage-downloads#partial_download).
import { UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";

export interface Range {
  readonly offset: number;
  readonly length: number;
}

/** The Range header for those bytes, last byte included. */
export const rangeHeader = ({ offset, length }: Range) => ({
  range: `bytes=${offset}-${offset + length - 1}`,
});

const CONTENT_RANGE = /^bytes (?<first>\d+)-(?<last>\d+)\/(?<total>\d+)$/u;

const unreadable = (reason: string) =>
  new UnexpectedAnswer({ reason, service: "Google Drive" });

/**
 * The part an answer holds, checked against what was asked: it starts at the offset asked for,
 * and is no longer than asked. An answer without Content-Range is the whole file, cut here. One in
 * which something was changed is refused: its bytes may stand elsewhere than in the file.
 */
export const partOf = (
  asked: Range,
  answer: {
    readonly base64: string;
    readonly blanked?: true;
    readonly headers: Readonly<Record<string, string>>;
  }
) =>
  Effect.gen(function* part() {
    if (answer.blanked === true) {
      return yield* unreadable(
        "something in the part was changed, so it is not byte for byte what Drive has (without range, the file is handed on and says so in blanked)"
      );
    }
    const bytes = Buffer.from(answer.base64, "base64");
    const said = answer.headers["content-range"];
    if (said === undefined) {
      // The whole file came back: keep only the bytes asked for.
      const kept = bytes.subarray(
        Math.min(asked.offset, bytes.length),
        Math.min(asked.offset + asked.length, bytes.length)
      );
      return {
        base64: kept.toString("base64"),
        offset: asked.offset,
        size: kept.length,
        total: bytes.length,
      };
    }
    const found = CONTENT_RANGE.exec(said)?.groups;
    if (found === undefined) {
      return yield* unreadable("the part's Content-Range could not be read");
    }
    const first = Number(found.first);
    const last = Number(found.last);
    const total = Number(found.total);
    if (
      first !== asked.offset ||
      last < first ||
      last - first + 1 !== bytes.length ||
      bytes.length > asked.length ||
      last >= total
    ) {
      return yield* unreadable(
        "the part Drive answered is not the one asked for"
      );
    }
    return {
      base64: answer.base64,
      offset: first,
      size: bytes.length,
      total,
    };
  });
