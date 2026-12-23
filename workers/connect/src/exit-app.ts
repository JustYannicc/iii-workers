// Where a person mends the exit route a website goes out through: at the worker that keeps those
// routes. connect::accounts::web-can-sign-in marks its answer (`tailscale`) once that worker has a
// page in the console; this says how the page gets to the very route from there.
import type { webCanSignInFn } from "./contracts.ts";

export interface ExitApp {
  readonly name: string;
  readonly page: { readonly id: string; readonly section: string };
  /** The route's own field in the worker's settings, for a console that opens no pages. */
  readonly settings: (route: string) => string;
}

export const exitAppOf = ({
  tailscale,
}: typeof webCanSignInFn.output.Type): ExitApp | undefined =>
  tailscale?.page === true
    ? {
        name: "Tailscale",
        page: { id: "tailscale", section: "egress-routes" },
        settings: (route) =>
          [
            "#/configuration/workers",
            encodeURIComponent(tailscale.configuration_id),
            "egress/routes",
            encodeURIComponent(route),
            "exit_nodes",
          ].join("/"),
      }
    : undefined;
