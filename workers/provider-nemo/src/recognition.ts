import { Effect, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { RecognitionFailed } from "./contracts.ts";

export interface Endpoint {
  readonly port: number;
  readonly model: string;
}

// Only the host can bind a recognizer. Neither an audio request nor a setting
// can redirect a recording. Model names are the ids advertised by the server.
export const endpoint = (
  port: string | undefined,
  model: string | undefined
): Endpoint | undefined => {
  if (
    port === undefined ||
    !/^[1-9][0-9]{0,4}$/u.test(port) ||
    Number(port) > 65_535 ||
    model === undefined ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(model)
  ) {
    return undefined;
  }
  return { port: Number(port), model };
};

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.String.check(Schema.isMaxLength(100_000)),
    })
  )
);
const badResponse = () => new RecognitionFailed({ reason: "invalid_response" });

export const recognize = (server: Endpoint, body: FormData) =>
  Effect.gen(function* request() {
    body.set("model", server.model);
    body.set("response_format", "json");
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(
        `http://127.0.0.1:${server.port}/v1/audio/transcriptions`
      ).pipe(HttpClientRequest.bodyFormData(body))
    );
    if (response.status !== 200) {
      return yield* new RecognitionFailed({ reason: "unavailable" });
    }
    const payload = yield* response.stream.pipe(
      Stream.decodeText(),
      Stream.runFoldEffect(
        () => "",
        (text, chunk) =>
          text.length + chunk.length > 650_000
            ? Effect.fail(badResponse())
            : Effect.succeed(text + chunk)
      )
    );
    const result = yield* decode(payload).pipe(Effect.mapError(badResponse));
    return result.text.trim();
  }).pipe(
    Effect.scoped,
    Effect.timeout("90 seconds"),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(new RecognitionFailed({ reason: "timeout" }))
    ),
    Effect.catchTag("HttpClientError", () =>
      Effect.fail(new RecognitionFailed({ reason: "unavailable" }))
    ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provide(FetchHttpClient.layer)
  );
