// What the wire tests send and expect, written out byte for byte from WIRE.md. An answer is the
// status line, the headers in the order the listener sends them, and the body; the Date value is
// <date> (wire-client.ts).
import { createHash } from "node:crypto";

import { request } from "./wire-client.ts";
import { LOGIN } from "./wire-harness.ts";

export const ID = "f39440d4-146c-42dc-bc2d-86fe069f5573";
export const OTHER_ID = "0b9e3c64-6a4f-4c8e-9a51-1f1f3f2d7c10";

const REASONS = {
  200: "OK",
  201: "Created",
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  413: "Payload Too Large",
  503: "Service Unavailable",
} as const;
type Code = keyof typeof REASONS;

/** A refusal: every code from 400 up, always an empty JSON object, and the connection closes. */
export const refused = (code: Exclude<Code, 200 | 201>) =>
  `HTTP/1.1 ${code} ${REASONS[code]}\r\nconnection: close\r\ncache-control: no-store\r\ncontent-length: 2\r\ncontent-type: application/json\r\nx-content-type-options: nosniff\r\nDate: <date>\r\n\r\n{}`;

/** A success: JSON or a WAV, and the connection stays open. */
export const answered = (
  code: 200 | 201,
  body: Uint8Array,
  type = "application/json"
) =>
  `HTTP/1.1 ${code} ${REASONS[code]}\r\ncache-control: no-store\r\ncontent-length: ${body.byteLength}\r\ncontent-type: ${type}\r\nx-content-type-options: nosniff\r\nDate: <date>\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\n${Buffer.from(body).toString("latin1")}`;

type Detail = Item & {
  readonly seconds?: number;
  readonly title: string;
  readonly transcript?: string;
};
type Preview = Detail & { readonly truncated: boolean };
type Answer =
  | Item
  | Detail
  | readonly Item[]
  | readonly Preview[]
  | { readonly id: string };

/** A value as the listener writes JSON: UTF-8 of JSON.stringify. */
export const json = (value: Answer) =>
  Buffer.from(JSON.stringify(value), "utf-8");

export const receipt = (id: string) => json({ id });

export const OWNER: readonly [string, string] = ["Tailscale-User-Login", LOGIN];

export interface Item {
  readonly audio: "" | "wav";
  readonly createdAt: number;
  readonly id: string;
  readonly source: "android" | "ride" | "mac" | "windows" | "clip";
  readonly text: string;
}

export const note = (overrides: Partial<Item> = {}): Item => ({
  audio: "",
  createdAt: 1_700_000_000_000,
  id: ID,
  source: "mac",
  text: "A short thought ☀",
  ...overrides,
});

/** A 16-bit PCM WAV: `frames` frames of `fill`, `channels` channels at `rate`. */
export const wavOf = (
  frames: number,
  fill = 1,
  rate = 16_000,
  channels = 1
) => {
  const data = frames * channels * 2;
  const bytes = Buffer.alloc(44 + data, fill);
  bytes.write("RIFF", 0, "latin1");
  bytes.writeUInt32LE(36 + data, 4);
  bytes.write("WAVEfmt ", 8, "latin1");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "latin1");
  bytes.writeUInt32LE(data, 40);
  return bytes;
};

/** A text capture's PUT. */
export const putText = (
  item: Item,
  headers: readonly (readonly [string, string])[] = [
    OWNER,
    ["Content-Type", "application/json"],
  ],
  path = `/v1/items/${item.id}`
) => {
  const body = json(item);
  return request(
    "PUT",
    path,
    [...headers, ["Content-Length", String(body.byteLength)]],
    body
  );
};

/** The metadata header's value for `item`: padded base64 of its JSON. */
export const metadata = (item: Item) =>
  Buffer.from(JSON.stringify(item), "utf-8").toString("base64");

/** A recording's PUT, the metadata in `header`. */
export const putWav = (
  header: string,
  item: Item,
  wav: Uint8Array,
  extra: readonly (readonly [string, string])[] = []
) =>
  request(
    "PUT",
    `/v1/items/${item.id}`,
    [
      OWNER,
      ["Content-Type", "audio/wav"],
      [header, metadata(item)],
      ["Content-Length", String(wav.byteLength)],
      ...extra,
    ],
    wav
  );

export const get = (path: string, headers = [OWNER]) =>
  request("GET", path, headers);

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
