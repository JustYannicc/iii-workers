// The registries the shadcn CLI reads, served from ../registry-source on 127.0.0.1: shadcn's own
// (https://ui.shadcn.com/r) under /shadcn, and Dashboard Blocks' free one
// (https://www.dashboardblocks.com/r/base) under /dashboardblocks/base. An item's links to either
// registry are pointed back here as it is served, so the CLI never leaves this machine; the files
// stay byte for byte what the registries sent.
//
// With `record`, a file not there yet is fetched from its registry first and kept: that is how
// `pnpm record` fills registry-source with exactly what the CLI asks for. Only the free Dashboard
// Blocks registry is ever served or fetched: a path outside `base/` is refused, so no Pro block
// can come in; tests/sources.test.ts holds what registry-source keeps to the same.
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const source = fileURLToPath(
  new URL("../registry-source/", import.meta.url)
);

/** Where each local prefix comes from, and the paths under it that may be fetched. */
export const upstreams = {
  dashboardblocks: {
    allowed: /^base\/[a-z0-9-]+\.json$/u,
    origin: "https://www.dashboardblocks.com/r/",
  },
  shadcn: {
    allowed:
      /^(?:styles\/[a-z-]+|colors|icons)\/[a-z0-9-]+\.json$|^[a-z-]+\.json$/u,
    origin: "https://ui.shadcn.com/r/",
  },
} as const;

type Prefix = keyof typeof upstreams;

const prefixOf = (name: string): Prefix | undefined =>
  name === "dashboardblocks" || name === "shadcn" ? name : undefined;

/** The upstream's bytes for `wanted` under `prefix`, kept in registry-source. */
const fetched = async (prefix: Prefix, wanted: string, file: string) => {
  const upstream = upstreams[prefix];
  const response = await fetch(`${upstream.origin}${wanted}`);
  if (!response.ok) {
    throw new Error(`${upstream.origin}${wanted}: ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return bytes;
};

/** An item as served: its links to either registry point at this server. */
const pointedHere = (bytes: Buffer, url: string) => {
  let text = bytes.toString("utf-8");
  for (const [prefix, upstream] of Object.entries(upstreams)) {
    text = text.replaceAll(upstream.origin, `${url}/${prefix}/`);
  }
  return text;
};

export interface Registry {
  readonly close: () => void;
  /** Every path the CLI asked for, as `<prefix>/<path>`. */
  readonly requested: ReadonlySet<string>;
  /** The base of shadcn's registry here, for the CLI's `REGISTRY_URL`. */
  readonly shadcn: string;
  /** The address of a free Dashboard Block here. */
  readonly block: (name: string) => string;
}

/** Serves registry-source on a free port of 127.0.0.1; `record` fetches what is missing. */
export const serveRegistry = async ({
  record = false,
}: { readonly record?: boolean } = {}): Promise<Registry> => {
  const requested = new Set<string>();
  let url = "";
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const [, first = "", ...rest] = (request.url ?? "").split("/");
    const prefix = prefixOf(first);
    const wanted = path.posix.normalize(rest.join("/"));
    const file = path.join(source, first, wanted);
    // Only the free registry and shadcn's are served, whether fetched now or kept from before.
    if (
      prefix === undefined ||
      !file.startsWith(source) ||
      !upstreams[prefix].allowed.test(wanted)
    ) {
      response.writeHead(404).end();
      return;
    }
    requested.add(`${prefix}/${wanted}`);
    try {
      const bytes = await readFile(file).catch(async (error: unknown) => {
        if (!record) {
          throw error;
        }
        return await fetched(prefix, wanted, file);
      });
      response.end(pointedHere(bytes, url));
    } catch {
      response.writeHead(404).end();
    }
  };
  const server = createServer((request, response) => {
    void answer(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("the registry server has no port");
  }
  url = `http://127.0.0.1:${address.port}`;
  return {
    block: (name) => `${url}/dashboardblocks/base/${name}.json`,
    close: () => {
      server.close();
    },
    requested,
    shadcn: `${url}/shadcn`,
  };
};
