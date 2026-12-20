/* oxlint-disable no-bitwise -- a binary format and a hash: their fields and arithmetic are bits. */
// A stand-in for Edge's read-aloud service on loopback: the voice list over HTTP and turns over
// a WebSocket, speaking the protocol in src/edge/protocol.ts. Each connection takes the next
// behaviour from a list the test sets, so a test can make Edge refuse, drop, go quiet or speak.
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Schema } from "effect";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { EdgeEndpoint } from "../src/edge/endpoint.ts";
import { binaryFrame, parseText, textFrame } from "../src/edge/protocol.ts";

/** What one connection does: `skewed` refuses the token with a Date an hour ahead. */
export type Behaviour =
  | "speak"
  | "refuse"
  | "skewed"
  | "undated"
  | "drop"
  | "quiet"
  | "mute";

/** Seconds the `skewed` refusal's Date is ahead of this host's clock. */
export const SKEW_SECONDS = 3600;

export const VOICE_LIST = [
  {
    Gender: "Male",
    Locale: "en-US",
    LocaleName: "English (United States)",
    ShortName: "en-US-AndrewNeural",
    VoiceTag: { VoicePersonalities: ["Warm", "Confident"] },
  },
  {
    Gender: "Female",
    Locale: "en-US",
    LocaleName: "English (United States)",
    ShortName: "en-US-EmmaMultilingualNeural",
  },
  {
    Gender: "Female",
    Locale: "de-AT",
    LocaleName: "German (Austria)",
    ShortName: "de-AT-IngridNeural",
  },
  {
    Gender: "Female",
    Locale: "de-DE",
    LocaleName: "German (Germany)",
    ShortName: "de-DE-TanjaNeural",
  },
];

/** Seconds each spoken word takes in the stand-in's audio; words start 0.1 s in. */
export const WORD_SECONDS = 0.5;
const LEAD = 0.1;

/** MPEG-2 Layer III, 48 kbit/s, 24 kHz: 144 bytes and 24 ms a frame. */
export const mp3Frames = (count: number) => {
  const frame = new Uint8Array(144);
  frame.set([0xff, 0xf3, 0x64, 0xc4]);
  const all = new Uint8Array(144 * count);
  for (let index = 0; index < count; index += 1) {
    all.set(frame, index * 144);
  }
  return all;
};

const vintSize = (size: number) => {
  const bytes = new Uint8Array(8);
  bytes[0] = 0x01;
  let rest = size;
  for (let index = 7; index > 0; index -= 1) {
    bytes[index] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  return bytes;
};
const UNKNOWN = new Uint8Array([
  0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const element = (id: number[], content: Uint8Array) =>
  join(new Uint8Array(id), vintSize(content.length), content);

/** An OpusHead: one channel, `preSkip` samples, 24 kHz input. */
export const opusHead = (preSkip: number) =>
  new Uint8Array([
    ...Buffer.from("OpusHead"),
    1,
    1,
    preSkip & 0xff,
    preSkip >> 8,
    0xc0,
    0x5d,
    0,
    0,
    0,
    0,
    0,
  ]);

/** A WebM stream as Edge sends it: Segment and Cluster of unknown size, one 20 ms packet a block. */
export const webmOpus = (packets: number, preSkip = 312) => {
  const ebml = element(
    [0x1a, 0x45, 0xdf, 0xa3],
    element([0x42, 0x82], new Uint8Array(Buffer.from("webm")))
  );
  const tracks = element(
    [0x16, 0x54, 0xae, 0x6b],
    element([0xae], element([0x63, 0xa2], opusHead(preSkip)))
  );
  const blocks = Array.from({ length: packets }, (_, index) =>
    // Track 1, timecode, flags (keyframe, no lacing), then a CELT 20 ms packet (TOC 0xf8).
    element([0xa3], new Uint8Array([0x81, 0, index % 256, 0x80, 0xf8, 1, 2, 3]))
  );
  const cluster = join(
    new Uint8Array([0x1f, 0x43, 0xb6, 0x75]),
    UNKNOWN,
    element([0xe7], new Uint8Array([0])),
    ...blocks
  );
  return join(
    ebml,
    new Uint8Array([0x18, 0x53, 0x80, 0x67]),
    UNKNOWN,
    tracks,
    cluster
  );
};

export interface FakeEdge {
  readonly layer: Layer.Layer<EdgeEndpoint>;
  /** Behaviours for the next connections, in order; `speak` once they run out. */
  readonly next: Behaviour[];
  /** Each connection's address and the text frames it sent. */
  readonly seen: { readonly url: string; readonly frames: string[] }[];
  /** Answers for the next voice-list requests, in order; the list once they run out. */
  readonly listAnswers: number[];
  /** How many times the voice list was asked for. */
  readonly listRequests: () => number;
}

const OUTPUT_FORMAT = /"outputFormat":"(?<format>[^"]+)"/u;
/** The escaped text inside the SSML's prosody element. */
export const SPOKEN = /<prosody[^>]*>(?<text>[\s\S]*)<\/prosody>/u;

const speakTurn = (socket: WebSocket, config: string, ssml: string) => {
  const format = OUTPUT_FORMAT.exec(config)?.groups?.format ?? "";
  const text = SPOKEN.exec(ssml)?.groups?.text ?? "";
  const words = text.split(/\s+/u).filter((word) => word !== "");
  socket.send(textFrame("turn.start", "{}"));
  for (const [index, word] of words.entries()) {
    const offset = Math.round((LEAD + index * WORD_SECONDS) * 10_000_000);
    socket.send(
      textFrame(
        "audio.metadata",
        JSON.stringify({
          Metadata: [
            {
              Data: {
                Duration: 4_000_000,
                Offset: offset,
                text: { Length: word.length, Text: word },
              },
              Type: "WordBoundary",
            },
          ],
        })
      )
    );
  }
  const seconds = LEAD + words.length * WORD_SECONDS;
  const opus = format.startsWith("webm");
  const audio = opus
    ? webmOpus(Math.ceil(seconds / 0.02))
    : mp3Frames(Math.ceil(seconds / 0.024));
  // Two frames of audio, then the empty one that ends it, as Edge does.
  const half = Math.floor(audio.length / 2);
  const type = opus ? "audio/webm; codec=opus" : "audio/mpeg";
  socket.send(binaryFrame(audio.subarray(0, half), type));
  socket.send(binaryFrame(audio.subarray(half), type));
  socket.send(binaryFrame(new Uint8Array(), undefined));
  socket.send(textFrame("turn.end", "{}"));
};

/** Starts the stand-in for as long as the scope lives. */
export const fakeEdge = Effect.acquireRelease(
  Effect.promise(async () => {
    const next: Behaviour[] = [];
    const seen: FakeEdge["seen"] = [];
    const listAnswers: number[] = [];
    let listRequests = 0;
    const server = createServer((request, response) => {
      if (request.url?.startsWith("/voices/list") === true) {
        listRequests += 1;
        const status = listAnswers.shift() ?? 200;
        if (status !== 200) {
          response.writeHead(status).end();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(VOICE_LIST));
        return;
      }
      response.writeHead(404).end();
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, stream, head) => {
      const behaviour = next.shift() ?? "speak";
      const record: FakeEdge["seen"][number] = {
        frames: [],
        url: request.url ?? "",
      };
      seen.push(record);
      if (behaviour === "undated") {
        stream.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      if (behaviour === "refuse" || behaviour === "skewed") {
        const offset = behaviour === "skewed" ? SKEW_SECONDS * 1000 : 0;
        const date = new Date(Date.now() + offset).toUTCString();
        stream.end(
          `HTTP/1.1 403 Forbidden\r\nDate: ${date}\r\nContent-Length: 0\r\n\r\n`
        );
        return;
      }
      sockets.handleUpgrade(request, stream, head, (socket) => {
        socket.on("message", (data) => {
          const frame = Buffer.concat(
            Array.isArray(data)
              ? data
              : [
                  data instanceof ArrayBuffer
                    ? Buffer.from(new Uint8Array(data))
                    : data,
                ]
          ).toString("utf-8");
          record.frames.push(frame);
          if (parseText(frame).headers.get("Path") !== "ssml") {
            return;
          }
          if (behaviour === "drop") {
            socket.send(textFrame("turn.start", "{}"));
            socket.close(1007);
          } else if (behaviour === "mute") {
            socket.send(textFrame("turn.start", "{}"));
            socket.send(textFrame("turn.end", "{}"));
          } else if (behaviour === "speak") {
            speakTurn(socket, record.frames[0] ?? "", frame);
          }
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(server.address());
    const fake: FakeEdge = {
      layer: Layer.succeed(EdgeEndpoint, {
        socket: `ws://127.0.0.1:${port}/edge/v1?TrustedClientToken=test`,
        voices: `http://127.0.0.1:${port}/voices/list?trustedclienttoken=test`,
      }),
      listAnswers,
      listRequests: () => listRequests,
      next,
      seen,
    };
    return { fake, server, sockets };
  }),
  ({ server, sockets }) =>
    Effect.promise(async () => {
      for (const client of sockets.clients) {
        client.terminate();
      }
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    })
).pipe(Effect.map(({ fake }) => fake));
