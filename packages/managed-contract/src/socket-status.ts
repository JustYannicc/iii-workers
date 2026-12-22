import { flow } from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Reason } from "./status.ts";

export const socketStatusPath = "/internal/managed/status";
export const socketStatusMaxBytes = 512;

const closed = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]).check(Schema.isPropertyNames(Schema.Literals(Object.keys(fields))));

const positive = Schema.Int.check(Schema.isGreaterThan(0));
const protocol = Schema.Literal(1);

export const SocketStatus = closed({
  runSequence: positive,
  launchOrdinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  generation: positive,
  status: Schema.Union([
    closed({ protocol, ready: Schema.Literal(true) }),
    closed({ protocol, ready: Schema.Literal(false), reason: Reason }),
  ]),
});

// Rebuild in wire order even when the input keys arrived in another order.
export const encodeSocketStatus = flow(
  Schema.decodeUnknownOption(SocketStatus),
  (result): string | undefined => {
    if (Option.isNone(result)) {
      return;
    }
    const { runSequence, launchOrdinal, generation, status } = result.value;
    const body = JSON.stringify({
      runSequence,
      launchOrdinal,
      generation,
      status: status.ready
        ? { protocol: 1, ready: true }
        : { protocol: 1, ready: false, reason: status.reason },
    });
    return Buffer.byteLength(body) <= socketStatusMaxBytes ? body : undefined;
  }
);
