// A session as the text of a secret. iii's secrets worker takes 64 KiB, and what a site's pages
// keep in a browser can be megabytes, so a long one is compressed, and what still does not fit
// loses its largest page entries: a site's own caches, long before a cookie or a token.
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import { Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Saved, Unconfirmed } from "./store.ts";

/** The most iii's secrets worker keeps in one secret. */
const MOST_BYTES = 65_536;
/** Shorter ones stay as they are, which a web-sessions from before this reads too. */
const PLAIN_BYTES = 32_768;
/** The most a compressed one may grow to as it is read. */
const MOST_READ_BYTES = 32 * 1024 * 1024;

const Packed = Schema.fromJsonString(Schema.Struct({ br: Schema.String }));
const packedIn = Schema.decodeOption(Packed);

const sizeOf = (text: string) => Buffer.byteLength(text);

const packed = (text: string) =>
  sizeOf(text) <= PLAIN_BYTES
    ? text
    : JSON.stringify({
        br: brotliCompressSync(text, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
        }).toString("base64"),
      });

/** The session's text as it was before it was compressed; any other text as it is. */
export const unpacked = (text: string): string =>
  Option.match(packedIn(text), {
    onNone: () => text,
    onSome: ({ br }) => {
      try {
        return brotliDecompressSync(Buffer.from(br, "base64"), {
          maxOutputLength: MOST_READ_BYTES,
        }).toString();
      } catch {
        // As good as none: sign in again.
        return "";
      }
    },
  });

/** What one secret holds of an account. */
export interface Held {
  readonly session?: Saved | undefined;
  readonly unconfirmed?: Unconfirmed | undefined;
}

type Area = "session_storage" | "storage";
interface Entry {
  readonly area: Area;
  readonly key: string;
  readonly of: "session" | "unconfirmed";
  readonly origin: string;
  readonly size: number;
}

const savedOf = (held: Held, of: Entry["of"]) =>
  of === "session" ? held.session : held.unconfirmed?.session;

const entriesOf = (held: Held): Entry[] =>
  (["session", "unconfirmed"] as const).flatMap((of) =>
    (["storage", "session_storage"] as const).flatMap((area) =>
      Object.entries(savedOf(held, of)?.[area] ?? {}).flatMap(
        ([origin, entries]) =>
          Object.entries(entries).map(([key, value]) => ({
            area,
            key,
            of,
            origin,
            size: sizeOf(key) + sizeOf(value),
          }))
      )
    )
  );

const withoutIn = (saved: Saved, gone: readonly Entry[]): Saved => {
  const left = (area: Area) =>
    Object.fromEntries(
      Object.entries(saved[area] ?? {}).map(([origin, entries]) => [
        origin,
        Object.fromEntries(
          Object.entries(entries).filter(
            ([key]) =>
              !gone.some(
                (one) =>
                  one.area === area && one.origin === origin && one.key === key
              )
          )
        ),
      ])
    );
  const rest = { ...saved, storage: left("storage") };
  return saved.session_storage === undefined
    ? rest
    : { ...rest, session_storage: left("session_storage") };
};

const without = ({ session, unconfirmed }: Held, gone: readonly Entry[]) => ({
  session:
    session === undefined
      ? undefined
      : withoutIn(
          session,
          gone.filter(({ of }) => of === "session")
        ),
  unconfirmed:
    unconfirmed === undefined
      ? undefined
      : {
          ...unconfirmed,
          session: withoutIn(
            unconfirmed.session,
            gone.filter(({ of }) => of === "unconfirmed")
          ),
        },
});

/**
 * The secret's text for `held`, as `encode` writes it, and how it came to fit: its own size, and
 * how many of the pages' entries were left out. Undefined when the cookies alone are too much.
 */
export const fitted = (held: Held, encode: (held: Held) => string) => {
  const whole = encode(held);
  const bytes = sizeOf(whole);
  let text = packed(whole);
  const entries = entriesOf(held).toSorted((a, b) => b.size - a.size);
  let leftOut = 0;
  while (sizeOf(text) > MOST_BYTES) {
    if (leftOut === entries.length) {
      return { bytes, leftOut, text: undefined };
    }
    leftOut += 1;
    text = packed(encode(without(held, entries.slice(0, leftOut))));
  }
  return { bytes, leftOut, text };
};

/** How large a session was and what of it was left out go on the event: numbers only. */
export const noteSize = ({ bytes, leftOut, text }: ReturnType<typeof fitted>) =>
  Effect.gen(function* note() {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isSome(log)) {
      log.value.set({
        web: {
          session_bytes: bytes,
          session_entries_left_out: leftOut,
          session_too_large: text === undefined,
        },
      });
    }
  });
