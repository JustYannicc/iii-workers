import assert from "node:assert/strict";

import { Effect, Predicate, Schema } from "effect";

import type { Service } from "../src/contracts.ts";
import { defaults } from "../src/settings.ts";
import { resizeIcon } from "../src/site-icon-image.ts";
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
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

export const ico = (image: Buffer) => {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, image]);
};

/** A two-by-two favicon as Windows writes one: a 32-bit bitmap, bottom row first, then its mask. */
export const bitmap = Buffer.alloc(40 + 16 + 8);
bitmap.writeUInt32LE(40, 0);
bitmap.writeInt32LE(2, 4);
bitmap.writeInt32LE(4, 8);
bitmap.writeUInt16LE(1, 12);
bitmap.writeUInt16LE(32, 14);
// Blue, green, red, alpha: the bottom row is red and clear, the top row green and blue.
bitmap.set([0, 0, 255, 255, 0, 0, 0, 0], 40);
bitmap.set([0, 255, 0, 255, 255, 0, 0, 128], 48);

// web/v1.4.1 crates/config-client update_filters, normalized by the 0.28 engine.
export const webObserver = {
  filters: {
    $and: [
      { "input.event_type": { $eq: "configuration:updated" } },
      { "input.id": { $eq: "configured-web" } },
    ],
  },
  state: "active",
  target: { function_id: "web::on-config-change" },
  worker: { worker_name: "web" },
};

type File = string | Buffer | { location: string };

// Relevant fields from iii 0.28.0 with the public-only web fork. Stock 1.4.1
// has the same info envelope but omits public_only from the request properties.
export const webInfo = {
  function_id: "web::fetch",
  request_schema: {
    properties: { public_only: { type: "boolean", default: false } },
  },
};

export const notPublic = {
  error: "not_public",
  hop: 0,
  message: "Public destination required at hop 0",
  ok: false,
};

export const web =
  (files: Record<string, File>, visited: string[]): Intercept =>
  ({ functionId, payload }, proceed) => {
    if (functionId === "engine::functions::info") {
      assert.deepEqual(payload, { function_id: "web::fetch" });
      return Effect.succeed(webInfo);
    }
    if (functionId === "engine::observers::list") {
      return Effect.succeed({ observers: [webObserver] });
    }
    if (functionId === "configuration::get") {
      assert.deepEqual(payload, { id: "configured-web", raw: false });
      return Effect.succeed({
        id: "configured-web",
        value: { allow_loopback: false },
      });
    }
    if (functionId !== fetchIconPart.id) {
      return proceed;
    }
    const request = Schema.decodeUnknownSync(fetchIconPart.input)(payload);
    assert.equal(request.public_only, true);
    assert.equal(request.follow_redirects, false);
    const url = new URL(request.url);
    visited.push(url.href);
    const file = files[url.pathname];
    const redirect =
      file !== undefined && !Buffer.isBuffer(file) && !Predicate.isString(file);
    const bytes = redirect ? Buffer.alloc(0) : Buffer.from(file ?? "");
    const status = redirect ? 302 : 200;
    return Effect.succeed({
      ok: true,
      public_only: true,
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

// image-resize 0.3.3 answers with dimensions and writes the PNG to the output stream.
export const resized = (
  { payload }: Parameters<Intercept>[0],
  result = output,
  sent: Buffer[] = []
) => {
  const { input_channel, output_channel, metadata } = Schema.decodeUnknownSync(
    resizeIcon.input
  )(payload);
  return Effect.promise(async () => {
    assert.deepEqual(metadata, {
      max_bytes: 32_768,
      output_format: "png",
      strategy: "scale-to-fit",
      target_height: 64,
      target_width: 64,
    });
    const image = await input_channel.bytes();
    sent.push(image);
    await output_channel.write(Buffer.from(result, "base64"));
    await output_channel.close();
    return {
      format: "png",
      width: 1,
      height: 1,
      source_width: 1,
      source_height: 1,
      strategy: "scale-to-fit",
    };
  });
};
