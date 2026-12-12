// What belongs to the worker's machine, not to a setting someone can change while it runs.
import { Context, Layer, Schema } from "effect";

const Bucket = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)
);

export class HomeMachine extends Context.Service<
  HomeMachine,
  { readonly picturesBucket: string }
>()("home/Machine") {}

export const HOME_PICTURES_BUCKET_DEFAULT = "home";

/** HOME_PICTURES_BUCKET is read once when the worker starts; its bucket must exist in iii storage. */
export const machineLayer = Layer.succeed(HomeMachine, {
  picturesBucket: Schema.decodeUnknownSync(Bucket)(
    process.env.HOME_PICTURES_BUCKET ?? HOME_PICTURES_BUCKET_DEFAULT
  ),
});
