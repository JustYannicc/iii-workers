// What `view:` and `visibility:` on a contract say, checked when the contract is defined. The rest
// of views (the metadata, the HTML, `<worker>::ui-read`) is in view.ts.
import * as Schema from "effect/Schema";

/** Who may call a function in an app with views: the model, the app's views, or both. */
export const VISIBILITIES = ["model", "app"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

const Domains = Schema.optionalKey(Schema.Array(Schema.String));
const Granted = Schema.optionalKey(Schema.Struct({}));

/**
 * A view's resource fields beyond its name, as MCP Apps' `_meta.ui` of a resource, passed to MCP
 * hosts as written: the network origins it may reach (`csp`, nothing by default), the device
 * permissions it asks for, a border, a dedicated origin.
 */
export const ViewMeta = Schema.Struct({
  csp: Schema.optionalKey(
    Schema.Struct({
      baseUriDomains: Domains,
      connectDomains: Domains,
      frameDomains: Domains,
      resourceDomains: Domains,
    })
  ),
  domain: Schema.optionalKey(Schema.String),
  permissions: Schema.optionalKey(
    Schema.Struct({
      camera: Granted,
      clipboardWrite: Granted,
      geolocation: Granted,
      microphone: Granted,
    })
  ),
  prefersBorder: Schema.optionalKey(Schema.Boolean),
});
export type ViewCsp = NonNullable<(typeof ViewMeta.Type)["csp"]>;
export type ViewPermissions = NonNullable<
  (typeof ViewMeta.Type)["permissions"]
>;

/** A view and its resource fields, as a schema: two functions that share a view must agree on it. */
export const ViewDeclared = ViewMeta.mapFields((fields) => ({
  ...fields,
  name: Schema.String,
}));

/** A view: the file `views/<name>.html` (lowercase letters, digits and dashes) and its resource fields. */
export interface ViewOptions extends Readonly<typeof ViewMeta.Type> {
  readonly name: string;
}

/** `view:` on a contract: the view's name, or its name with resource fields. */
export type ViewDeclaration = string | ViewOptions;

export const VIEW_MIME = "text/html;profile=mcp-app";

const VIEW_NAME = /^[a-z0-9][a-z0-9-]*$/u;

/** The view declared on a contract, checked: its name names a file and nothing else. */
export const declaredView = (
  id: string,
  declaration: ViewDeclaration
): ViewOptions => {
  const view =
    typeof declaration === "string" ? { name: declaration } : declaration;
  if (!VIEW_NAME.test(view.name)) {
    throw new Error(
      `${id} view: "${view.name}" is not a view name; use lowercase letters, digits and dashes, the file views/<name>.html`
    );
  }
  return view;
};

/** The `ui://` address of a worker's view. */
export const viewUri = (worker: string, name: string) =>
  `ui://${worker}/${name}.html`;

/** The function that hands out a worker's views. */
export const viewReaderId = (worker: string) => `${worker}::ui-read`;

/** The visibility declared on a contract, checked: "model", "app" or both, each once. */
export const declaredVisibility = (
  id: string,
  visibility: readonly Visibility[]
): readonly Visibility[] => {
  const named = new Set<string>(visibility);
  if (
    named.size === 0 ||
    [...named].some((who) => !VISIBILITIES.some((known) => known === who))
  ) {
    throw new Error(
      `${id} visibility: name "model", "app" or both, as ["app"] or ["model", "app"]`
    );
  }
  return VISIBILITIES.filter((who) => named.has(who));
};
