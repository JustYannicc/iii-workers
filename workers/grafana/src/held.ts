// What every change goes through once the person approved it: that the uid in the call still names
// what they read. A uid says nothing to a person, so a call carries titles and names too, and nothing
// is changed when Grafana has it otherwise, or does not say.
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";

import { NotWhatWasApproved } from "./asking.ts";
import { grafana } from "./service.ts";

type What = NotWhatWasApproved["what"];

/**
 * How a call a person approved, and every read it is held to, is sent: a redirect is the answer,
 * since nobody can say that where it leads is what they read.
 */
export const exactly = (input: Omit<ServiceCall, "redirects">) =>
  grafana.send({ ...input, redirects: "none" });

export const notFound = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "not_found", what }));

/** What a file on Grafana's server sets up is left alone: the file is written over a change of it. */
export const fromAFile = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "comes_from_a_file", what }));

/** What a data source of another kind answers there is not known. */
const anotherKind = Effect.fail(
  new NotWhatWasApproved({ reason: "another_kind", what: "data source" })
);

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (what: What, holds: boolean) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ reason: "reads_otherwise", what }));

const Datasource = Schema.Struct({
  name: Schema.String,
  type: Schema.optionalKey(Schema.String),
  uid: Schema.optionalKey(Schema.String),
});

/** The data source of a uid is called what the person read, and is of one of these kinds where given. */
export const isDatasource = (
  account: string | undefined,
  uid: string,
  name: string,
  kinds?: readonly string[]
) =>
  exactly({
    account,
    method: "GET",
    params: { uid },
    path: "/api/datasources/uid/{uid}",
  }).pipe(
    grafana.as(Datasource),
    Effect.flatMap((found) =>
      heldTo("data source", found.name === name && found.uid === uid).pipe(
        Effect.andThen(
          kinds === undefined || kinds.includes(found.type ?? "")
            ? Effect.void
            : anotherKind
        )
      )
    )
  );
