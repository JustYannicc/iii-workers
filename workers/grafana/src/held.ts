// What every change goes through once the person approved it: that the uid in the call still names
// what they read. A uid says nothing to a person, so a call carries titles and names too, and nothing
// is changed when Grafana has it otherwise, or does not say.
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";

import type { DatasourceIn } from "./api-reads.ts";
import { NotWhatWasApproved } from "./asking.ts";
import { grafana } from "./service.ts";

type What = NotWhatWasApproved["what"];

/**
 * How a write a person approved in api::send, and the reads that and api::get-through are held to,
 * are sent: a redirect within Grafana is the answer.
 */
export const exactly = (
  input: Parameters<typeof grafana.sendHeld>[0] & Pick<ServiceCall, "headers">
) => grafana.sendHeld(input, constUndefined);

export const notFound = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "not_found", what }));

/** What a file on Grafana's server sets up is left alone: the file is written over a change of it. */
export const fromAFile = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "comes_from_a_file", what }));

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (what: What, holds: boolean) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ reason: "reads_otherwise", what }));

const Datasource = Schema.Struct({
  id: Schema.optionalKey(Schema.Int),
  name: Schema.String,
  uid: Schema.optionalKey(Schema.String),
});

/** The data source, by its uid or by the number older paths use, is called what the person read. */
export const isDatasource = (
  account: string | undefined,
  { by, id }: DatasourceIn,
  name: string
) =>
  exactly({
    account,
    method: "GET",
    params: { id },
    path:
      by === "number" ? "/api/datasources/{id}" : "/api/datasources/uid/{id}",
  }).pipe(
    grafana.as(Datasource),
    Effect.flatMap((found) =>
      heldTo(
        "data source",
        found.name === name &&
          id === (by === "number" ? String(found.id) : found.uid)
      )
    )
  );
