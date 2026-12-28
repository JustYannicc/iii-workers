/* oxlint-disable max-classes-per-file -- the ways a read fails, a few lines each. */
// How a call to an instance fails. Shared by every contract of the worker.
import * as Schema from "effect/Schema";

import { DestinationNotAllowed } from "./destination-error.ts";

export class UnknownInstance extends Schema.TaggedError<UnknownInstance>()(
  "UnknownInstance",
  { instance: Schema.String, known: Schema.Array(Schema.String) }
) {
  override get message() {
    return this.known.length === 0
      ? "No instance is configured: add one to the gateway's instances setting"
      : `No instance named ${JSON.stringify(this.instance)}; configured: ${this.known.join(", ")}`;
  }
}

export class KeyUnavailable extends Schema.TaggedError<KeyUnavailable>()(
  "KeyUnavailable",
  { code: Schema.String, instance: Schema.String }
) {
  override get message() {
    return `The management key of ${this.instance} did not resolve (${this.code})`;
  }
}

/** There may well be a key: whatever keeps it did not hand it out just now. */
export class KeyUnread extends Schema.TaggedError<KeyUnread>()("KeyUnread", {
  code: Schema.String,
  instance: Schema.String,
}) {
  override get message() {
    return `The management key of ${this.instance} could not be read just now (${this.code})`;
  }
}

/** The proxy does not take the key (401). */
export class ManagementRefused extends Schema.TaggedError<ManagementRefused>()(
  "ManagementRefused",
  {
    instance: Schema.String,
    reason: Schema.String,
    remembered: Schema.Boolean.annotate({
      description:
        "true: this key was refused before and nothing was sent this time, because CLIProxyAPI bans an address after 5 refused keys",
    }),
    status: Schema.Int,
  }
) {
  override get message() {
    return `${this.instance} refused the management key: ${this.reason}`;
  }
}

/** The proxy manages nothing from here, whatever the key (403): remote management off, or a ban. */
export class ManagementClosed extends Schema.TaggedError<ManagementClosed>()(
  "ManagementClosed",
  { instance: Schema.String, reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `${this.instance} refused management access (${this.status}): ${this.reason}`;
  }
}

export class InstanceUnreachable extends Schema.TaggedError<InstanceUnreachable>()(
  "InstanceUnreachable",
  { instance: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.instance} could not be reached: ${this.reason}`;
  }
}

export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  {
    instance: Schema.String,
    path: Schema.String,
    reason: Schema.String,
    status: Schema.Int,
  }
) {
  override get message() {
    return `${this.instance} answered ${this.path} with ${this.status}: ${this.reason}`;
  }
}

/** Everything a read of an instance can fail with. */
export const ReadFailure = Schema.Union([
  UnknownInstance,
  KeyUnavailable,
  KeyUnread,
  DestinationNotAllowed,
  ManagementRefused,
  ManagementClosed,
  InstanceUnreachable,
  UnexpectedAnswer,
]);
