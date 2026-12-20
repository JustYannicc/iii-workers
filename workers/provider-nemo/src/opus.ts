import { Effect } from "effect";
import type { Scope } from "effect";
import { TranscriptionFailed } from "iii-effect-adapters/transcription-session";
import type { Recognizer } from "iii-effect-adapters/transcription-session";
import { OpusDecoder } from "opus-decoder";

const MAX_PACKET_BYTES = 1275;
const MAX_PACKET_SAMPLES = 120;

type DecodeOpus = NonNullable<Recognizer["decodeOpus"]>;
type Rate = 16_000 | 24_000;

const failed = (reason: TranscriptionFailed["reason"]) =>
  new TranscriptionFailed({ reason });

const pcm16le = (samples: Float32Array, count: number) => {
  const bytes = new Uint8Array(count * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < count; index += 1) {
    const sample = samples[index];
    if (sample === undefined || !Number.isFinite(sample)) {
      return null;
    }
    const scaled = Math.round(sample < 0 ? sample * 32_768 : sample * 32_767);
    view.setInt16(index * 2, Math.max(-32_768, Math.min(32_767, scaled)), true);
  }
  return bytes;
};

const decodePacket = (
  decoder: OpusDecoder<Rate>,
  rate: Rate,
  packet: Uint8Array
) =>
  Effect.gen(function* decodeOpusPacket() {
    const [toc] = packet;
    if (
      packet.byteLength === 0 ||
      packet.byteLength > MAX_PACKET_BYTES ||
      // The Opus TOC's stereo bit is bit 2. Do not silently downmix a stereo frame.
      toc === undefined ||
      Math.floor(toc / 4) % 2 === 1
    ) {
      return yield* failed("invalid_audio");
    }

    const decoded = yield* Effect.try({
      try: () => decoder.decodeFrame(packet),
      catch: () => failed("invalid_audio"),
    });
    const [mono] = decoded.channelData;
    if (
      decoded.errors.length > 0 ||
      decoded.sampleRate !== rate ||
      decoded.samplesDecoded <= 0 ||
      decoded.samplesDecoded > (rate * MAX_PACKET_SAMPLES) / 1000 ||
      mono === undefined ||
      mono.length < decoded.samplesDecoded
    ) {
      return yield* failed("invalid_audio");
    }

    const pcm = pcm16le(mono, decoded.samplesDecoded);
    if (pcm === null) {
      return yield* failed("invalid_audio");
    }
    return pcm;
  });

/** Opens a mono raw-packet decoder whose WASM memory is released with the scope. */
export const openOpus = (
  rate: Rate
): Effect.Effect<DecodeOpus, TranscriptionFailed, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const decoder = new OpusDecoder({
          channelMappingTable: [0],
          channels: 1,
          coupledStreamCount: 0,
          sampleRate: rate,
          streamCount: 1,
        });
        try {
          await decoder.ready;
        } catch (error) {
          decoder.free();
          throw error;
        }
        return decoder;
      },
      catch: () => failed("provider"),
    }),
    (decoder) =>
      Effect.sync(() => {
        decoder.free();
      })
  ).pipe(
    Effect.map((decoder) => (packet) => decodePacket(decoder, rate, packet))
  );
