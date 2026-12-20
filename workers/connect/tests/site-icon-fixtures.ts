import assert from "node:assert/strict";

import { Effect, Predicate, Schema } from "effect";

import type { Service } from "../src/contracts.ts";
import { defaults } from "../src/settings.ts";
import { fetchIconPart, findIcon } from "../src/site-icons.ts";
import { makeWorld } from "./harness.ts";
import type { Intercept } from "./harness.ts";

export const service: Service = {
  api: { base_url: "https://api.news.example.org/v1" },
  auth: { type: "api_key", name: "X-Key", in: "header" },
  id: "bulletin",
  name: "Bulletin",
};
export const site = new URL("https://news.example.org/");

// Two different one-pixel PNGs: the engine must only keep what came back over the output stream.
export const input = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
export const output =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

export const ico = (image: Buffer) => {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, image]);
};

type File = string | Buffer | { location: string };

// web 1.4.1: completed HTTP errors are ok, a blocked host has no HTTP status.
export const web =
  (files: Record<string, File>, visited: string[]): Intercept =>
  ({ functionId, payload }, proceed) => {
    if (functionId !== fetchIconPart.id) {
      return proceed;
    }
    const request = Schema.decodeUnknownSync(fetchIconPart.input)(payload);
    const url = new URL(request.url);
    visited.push(url.href);
    const file = files[url.pathname];
    if (file === "blocked") {
      return Effect.succeed({
        ok: false,
        error: "blocked_host",
        message: "blocked",
      });
    }
    const redirect =
      file !== undefined && !Buffer.isBuffer(file) && !Predicate.isString(file);
    const bytes = redirect ? Buffer.alloc(0) : Buffer.from(file ?? "");
    const status = redirect ? 302 : 200;
    return Effect.succeed({
      ok: true,
      status: file === undefined ? 404 : status,
      headers: redirect ? file : {},
      response_format: "base64",
      body: bytes.subarray(0, request.max_bytes).toString("base64"),
      bytes_truncated: bytes.length > request.max_bytes,
    });
  };

export const visit = async (
  files: Record<string, File>,
  requests = 5,
  bytes = 1024
) => {
  const visited: string[] = [];
  const world = makeWorld({}, web(files, visited));
  const answer = await Effect.runPromise(
    findIcon(site, {
      ...defaults,
      site_icon_requests: requests,
      site_icon_html_bytes: bytes,
      site_icon_manifest_bytes: bytes,
      site_icon_image_bytes: bytes,
    }).pipe(Effect.provide(world.layer))
  );
  assert.equal(answer, null);
  return visited.map((value) => new URL(value).pathname);
};
