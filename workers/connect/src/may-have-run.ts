// The one field by which a failure says that what was asked may have been done.
import * as Schema from "effect/Schema";

/**
 * On a failure after a request that may have taken effect all the same. Without it, a failure of
 * connect::call-tool says that nothing was done; one of a request says nothing of it either way.
 */
export const MayHaveRun = Schema.optionalKey(
  Schema.Literal(true).annotate({
    description:
      "It went out, and the service may have done it all the same: look before trying again. Never sent again by connect.",
  })
);
