// What a request that asks for a change leaves open when its answer is missing or says nothing: whether
// the change was made. Shared by connect's own request code and the kit, so it imports neither.
import { say } from "./said.ts";
import type { Said } from "./said.ts";

/**
 * Whether a request asks for a change: any but a GET, and but a POST whose caller says that it only
 * reads. Of any other method `reads` is not believed.
 */
export const asksForChange = ({
  method,
  reads,
}: {
  readonly method: string;
  readonly reads?: boolean | undefined;
}) => method !== "GET" && !(method === "POST" && reads === true);

/** Said after `first`, a whole sentence with its full stop: nobody can tell whether it was made. */
export const leftOpen = (first: Said) =>
  say("said.joined", { first, rest: say("kit.redirected-write") });

/** The same after a reason that has no full stop yet. */
export const leftOpenAfter = (first: Said) =>
  say("said.then", { first, rest: say("kit.redirected-write") });
