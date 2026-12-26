/* oxlint-disable max-classes-per-file, no-redeclare -- why a copy failed, imported from one place; a schema and its type share a name. */
// Why an episode could not be copied. The console page has no use for these, so they stay out of what
// it loads. As with a feed, only the host is named.
import * as Schema from "effect/Schema";

export const CopyProblem = Schema.Literals([
  "not_listed",
  "not_a_recording",
  "not_found",
  "gone",
  "sign_in_refused",
  "refused",
  "busy",
  "unreachable",
  "timeout",
  "blocked_address",
  "address_unusable",
  "too_large",
  "storage_unavailable",
  "storage_silent",
  "host_disk",
]);
export type CopyProblem = typeof CopyProblem.Type;

const COPY_WORDS = {
  address_unusable: "the feed gives no web address for the recording",
  blocked_address: "the recording is on this host or a private network",
  busy: "the host asked to be left alone for a while",
  gone: "the host says the recording is gone for good",
  host_disk: "the recording could not be written on the worker's own host",
  not_a_recording:
    "what the host sent is no audio or video file, such as a web page or a list of parts",
  not_found: "the recording is not where the feed says",
  not_listed:
    "the feed no longer lists the episode, and a private episode's address is only in its feed",
  refused: "the host refused to send the recording",
  sign_in_refused: "the host did not accept the key or password for it",
  storage_silent:
    "iii's storage did not answer, so nobody knows whether the copy is there; nothing was copied, look again in a moment",
  storage_unavailable:
    "iii's storage did not take it; check that the storage worker runs and the bucket in the settings exists",
  timeout: "the host did not send it in time",
  too_large:
    "the recording is larger than the largest_recording_megabytes setting",
  unreachable: "the host could not be reached, or stopped sending",
} satisfies Record<CopyProblem, string>;

/** This host's disk did not take a recording. */
export class DiskRefused extends Schema.TaggedError<DiskRefused>()(
  "DiskRefused",
  {}
) {}

/** An episode could not be copied. What was begun of it is deleted. */
export class CopyFailed extends Schema.TaggedError<CopyFailed>()("CopyFailed", {
  episode_id: Schema.String,
  host: Schema.optionalKey(Schema.String),
  reason: CopyProblem,
}) {
  override get message() {
    return `${this.host ?? "The episode"}: ${COPY_WORDS[this.reason]}.`;
  }
}
