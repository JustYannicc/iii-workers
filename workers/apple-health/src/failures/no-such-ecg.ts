import { Schema } from "effect";

export class NoSuchEcg extends Schema.TaggedError<NoSuchEcg>()("NoSuchEcg", {
  ecg: Schema.String,
}) {
  override get message() {
    return `The export holds no ECG ${this.ecg}; apple-health::ecgs::list names them.`;
  }
}
