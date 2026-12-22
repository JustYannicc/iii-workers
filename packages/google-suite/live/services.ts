// The services a sign-in stand-in plays, read from the workers' own descriptions, so what is asked
// for is what the workers ask for, with every address of Google's moved to the stand-in.
import { pathToFileURL } from "node:url";

import { Service } from "connect/contracts";
import { Option, Schema, SchemaGetter } from "effect";

type Description = typeof Service.Type;

/** What a worker's module exports: a description, or the connect kit made from one. */
const Exported = Schema.Union([
  Service,
  Schema.Struct({ service: Service }).pipe(
    Schema.decodeTo(Service, {
      decode: SchemaGetter.transform(({ service }) => service),
      encode: SchemaGetter.transform((service) => ({ service })),
    })
  ),
]);
const readModule = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);
const readExported = Schema.decodeUnknownOption(Exported);

/** `service` with its sign-in, its API and its who-am-I at `origin`. */
export const movedTo = (service: Description, origin: string): Description => {
  const { auth, identity } = service;
  if (auth.type !== "oauth2" || identity === undefined) {
    throw new Error(`${service.id} does not sign in as Google's services do`);
  }
  // Media comes from an https origin only, so a service that has one goes without it here.
  const { media_origins: _media, ...api } = service.api;
  return {
    ...service,
    api: { ...api, base_url: origin },
    auth: {
      ...auth,
      authorization_endpoint: `${origin}/o/oauth2/v2/auth`,
      issuer: origin,
      token_endpoint: `${origin}/token`,
    },
    identity: { ...identity, url: `${origin}/v1/userinfo` },
  };
};

/** Every service the modules at `paths` describe, moved to `origin`; throws when there is none. */
export const loadServices = async (
  paths: readonly string[],
  origin: string
): Promise<Description[]> => {
  const modules = await Promise.all(
    paths.map(async (path) => {
      const module: unknown = await import(pathToFileURL(path).href);
      return Object.values(readModule(module));
    })
  );
  const found = modules.flatMap((each) =>
    each.flatMap((exported) => Option.toArray(readExported(exported)))
  );
  const services = [
    ...new Map(found.map((service) => [service.id, service])).values(),
  ];
  if (services.length === 0) {
    throw new Error("those modules describe no service");
  }
  return services.map((service) => movedTo(service, origin));
};
