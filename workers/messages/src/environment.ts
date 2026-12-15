// What whoever runs the engine decides for the hub, in its environment, never in a setting: any
// caller of configuration::set can change a setting, and these say where a write may leave out
// who receives it, which stored files may go to someone else, and where a person's received
// files go.
//
// `MESSAGES_DATABASE`: the `database` worker's connection the message history is kept in;
// `messages` unless set. A setting could point the history at another database, so it is not one.
//
// `MESSAGES_OWN_CHATS`: the chats named as the person's own (own.ts), chat ids separated by
// commas. `MESSAGES_FILE_BUCKETS`: the storage buckets a write may send a file from, separated by
// commas; unset, no file is sent. `MESSAGES_ATTACHMENTS_BUCKET`: the bucket
// messages::attachments::get puts received files into; unset, it puts none anywhere.
import { Config, Context, Effect, Layer, Option } from "effect";

/** A comma-separated list in the hub's environment; empty when it is unset. */
export const listed = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) =>
      value
        .split(",")
        .map((each) => each.trim())
        .filter((each) => each !== "")
    ),
    Effect.orElseSucceed((): readonly string[] => [])
  );

/** Where files go in iii's storage worker, as the hub's environment names it. */
export interface FileBuckets {
  /** Where messages::attachments::get puts files; none when unset. */
  readonly attachments: Option.Option<string>;
  /** The buckets a write may send a file from; none when unset. */
  readonly sendFrom: readonly string[];
}

export class Buckets extends Context.Service<Buckets, FileBuckets>()(
  "messages/Buckets"
) {}

export const OWN_CHATS = "MESSAGES_OWN_CHATS";
export const FILE_BUCKETS = "MESSAGES_FILE_BUCKETS";
export const ATTACHMENTS_BUCKET = "MESSAGES_ATTACHMENTS_BUCKET";
export const DATABASE = "MESSAGES_DATABASE";

/** The connection the history is kept in when the hub's environment names none. */
export const DEFAULT_DATABASE = "messages";

/** One name in the hub's environment; none when it is unset or blank. */
const single = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.map(Option.map((value) => value.trim())),
    Effect.map(Option.filter((value) => value !== "")),
    Effect.orElseSucceed(() => Option.none<string>())
  );

/** The `database` worker's connection that holds the history. */
export const databaseConnection = single(DATABASE).pipe(
  Effect.map(Option.getOrElse(() => DEFAULT_DATABASE))
);

/** The buckets from the hub's environment. */
export const bucketsFromEnvironment = Layer.effect(Buckets)(
  Effect.all({
    attachments: single(ATTACHMENTS_BUCKET),
    sendFrom: listed(FILE_BUCKETS),
  })
);
