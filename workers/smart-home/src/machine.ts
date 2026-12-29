// What belongs to the worker's machine, not to a setting someone can change while it runs.
import { Context, Layer, Schema } from "effect";

const Bucket = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)
);

const BackendName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)
);

export class HomeMachine extends Context.Service<
  HomeMachine,
  {
    /** The workers the layer takes as backends; any other worker serving the contract is not. */
    readonly backends: readonly string[];
    readonly picturesBucket: string;
  }
>()("home/Machine") {}

export const HOME_PICTURES_BUCKET_DEFAULT = "home";

/** HOME_BACKENDS: worker names, comma-separated. Unset or empty, the layer has no backend. */
export const backendsOf = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "")
    .map((name) => Schema.decodeUnknownSync(BackendName)(name));

/**
 * Read once when the worker starts. HOME_PICTURES_BUCKET's bucket must exist in iii storage;
 * HOME_BACKENDS names the backends, since any worker can register `<name>::home::info`.
 */
export const machineLayer = Layer.succeed(HomeMachine, {
  backends: backendsOf(process.env.HOME_BACKENDS),
  picturesBucket: Schema.decodeUnknownSync(Bucket)(
    process.env.HOME_PICTURES_BUCKET ?? HOME_PICTURES_BUCKET_DEFAULT
  ),
});
