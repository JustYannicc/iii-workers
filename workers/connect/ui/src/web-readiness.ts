import type { webCanSignInFn } from "../../src/contracts.ts";
import { notReadyWords } from "./failure-words.ts";

export interface ExitRoute {
  readonly route: string;
  readonly configuration: string;
}

export interface WebBlock {
  readonly message: string;
  readonly exit?: ExitRoute;
}

export type WebOptions = typeof webCanSignInFn.output.Type;

// Only a positive answer enables the row. A missing entry is still being checked.
export type WebReadiness = ReadonlyMap<
  string,
  WebBlock | { readonly options: WebOptions }
>;

export const webBlock = (
  answer: typeof webCanSignInFn.output.Type,
  name: string
): WebBlock | null => {
  if (answer.ready) {
    return null;
  }
  const message = notReadyWords(answer, name);
  const { route, route_state: state, tailscale } = answer;
  if (
    answer.why === "route_unavailable" &&
    (state === "not_set_up" || state === "down" || state === "exit_offline") &&
    route !== undefined &&
    route !== "" &&
    tailscale?.page === true
  ) {
    return {
      exit: { configuration: tailscale.configuration_id, route },
      message,
    };
  }
  return { message };
};
