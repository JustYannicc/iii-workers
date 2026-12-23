import type { webCanSignInFn } from "../../src/contracts.ts";
import { exitAppOf } from "../../src/exit-app.ts";
import type { ExitApp } from "../../src/exit-app.ts";
import { notReadyWords } from "./failure-words.ts";

export interface ExitRoute {
  readonly app: ExitApp;
  readonly route: string;
}

export interface WebBlock {
  /** It is still being asked: nothing is wrong yet. */
  readonly checking?: true;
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
  const { route, route_state: state } = answer;
  const app = exitAppOf(answer);
  if (
    answer.why === "route_unavailable" &&
    (state === "not_set_up" || state === "down" || state === "exit_offline") &&
    route !== undefined &&
    route !== "" &&
    app !== undefined
  ) {
    return { exit: { app, route }, message };
  }
  return { message };
};
