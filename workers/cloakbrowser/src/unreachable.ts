// CloakHQ did not answer a read as it should.
import { Schema } from "effect";

/** CloakHQ did not answer as it should; `step` says which read, `status` its HTTP status. */
export class CloakHQUnreachable extends Schema.TaggedError<CloakHQUnreachable>()(
  "CloakHQUnreachable",
  {
    step: Schema.Literals(["latest", "manifest", "signature"]),
    status: Schema.optionalKey(Schema.Int),
  }
) {}
