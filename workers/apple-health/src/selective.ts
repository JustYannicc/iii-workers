// The zip decoder handed to fflate: it inflates only a file that may be the export, and every other
// file passes by uninflated.
import { constVoid } from "effect/Function";
import { UnzipInflate } from "fflate";
import type { AsyncFlateStreamHandler, UnzipDecoder } from "fflate";

const EMPTY = new Uint8Array(0);

/** A decoder class for `Unzip.register` that inflates the files `wanted` names. */
export const selectiveInflate = (wanted: (name: string) => boolean) =>
  class Selective implements UnzipDecoder {
    static readonly compression = 8;
    // fflate replaces it before any data arrives.
    ondata: AsyncFlateStreamHandler = constVoid;
    private readonly inner: UnzipInflate | undefined;
    constructor(name: string) {
      if (wanted(name)) {
        this.inner = new UnzipInflate();
        this.inner.ondata = (error, data, final) => {
          this.ondata(error, data, final);
        };
      }
    }
    push(data: Uint8Array, final: boolean): void {
      if (this.inner !== undefined) {
        this.inner.push(data, final);
      } else if (final) {
        this.ondata(null, EMPTY, true);
      }
    }
  };
