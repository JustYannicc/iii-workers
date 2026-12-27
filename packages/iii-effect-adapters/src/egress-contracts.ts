// The egress functions of the Tailscale worker. Older versions omit gate and exit details.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const RouteName = Schema.Struct({
  route: Schema.String.annotate({
    description: "The route's name, such as home.",
  }),
});

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const egressStatus = defineFunction({
  description:
    "Whether an egress route is up: its daemon runs, its exit node is the route's, and that node is online. Returns its proxies and whether the tailscale worker currently holds their gates.",
  id: "tailscale::egress::status",
  input: RouteName,
  output: Schema.Struct({
    route: maybe(Schema.String),
    since: maybe(Schema.Int),
    exit_node: maybe(
      Schema.Struct({
        name: Schema.String,
        online: Schema.Boolean,
        in_use: Schema.Boolean,
      })
    ),
    http_proxy: maybe(Schema.String),
    listening: Schema.optionalKey(
      Schema.Struct({
        http: Schema.NullOr(Schema.Boolean),
        socks: Schema.Boolean,
      })
    ),
    proxy: maybe(Schema.String),
    reason: maybe(Schema.String),
    /**
     * True only while the route's own tailscaled runs. Older tailscale workers leave it out.
     * A route with nothing started still reports an exit node, offline, so this is what tells a
     * route that is not running from one whose exit node is offline.
     */
    daemon: maybe(Schema.Boolean),
    /**
     * True only while the kernel keeps that tailscaled from connecting past its exit node,
     * whatever state its node is in. Older tailscale workers cannot do it and leave it out.
     */
    locked: maybe(Schema.Boolean),
    up: Schema.Boolean,
  }),
  readOnly: true,
});

export const egressRoutes = defineFunction({
  description:
    "Every egress route the tailscale worker has, with its exit nodes in order of preference and its state.",
  id: "tailscale::egress::routes::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    routes: Schema.Array(
      Schema.Struct({
        exit_nodes: Schema.Array(Schema.String),
        /** fail-closed keeps the first exit node; fail-over goes on to the next one online. */
        on_down: maybe(Schema.String),
        route: Schema.String,
        /** None until the worker has read it once. */
        state: maybe(
          Schema.Struct({
            exit_node: Schema.Struct({ name: Schema.String }),
            reason: maybe(Schema.String),
            up: Schema.Boolean,
          })
        ),
      })
    ),
  }),
  readOnly: true,
});

export const egressVerify = defineFunction({
  description:
    "Fetches a check page through an egress route and says whether its exit address is proven by the route's list or tailnet.",
  id: "tailscale::egress::verify",
  input: RouteName,
  output: Schema.Struct({
    ok: Schema.Boolean,
    route: maybe(Schema.String),
    direct_address: maybe(Schema.String),
    address_seen: maybe(Schema.String),
    expected_by: Schema.optionalKey(
      Schema.NullOr(Schema.Literals(["list", "tailnet"]))
    ),
    exit_node: maybe(Schema.String),
    reason: maybe(Schema.String),
  }),
  readOnly: true,
});
