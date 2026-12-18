// The proof server, for a proof on a throwaway engine: one process serving two stand-ins on
// loopback. A stand-in of Amazon's device API (live/amazon.ts) on one port, which connect's Amazon
// device sign-in registers with; and a stand-in of Audible's API on another, answering the paths
// this worker uses in Audible's shapes and serving one book as AAXC. The Audible side takes only
// the access tokens the Amazon side issued (renewals included, none after the device is removed),
// and seals each licence's voucher for the device that registered: the serial connect made up and
// the customer the stand-in named. Nothing here reaches Amazon or Audible.
//
//   node live/stand-in.ts
//
// Ports: AUDIBLE_PROOF_PORT (Audible, 4710 unless set) and AUDIBLE_PROOF_AMAZON_PORT (Amazon, 4712).
// The book is tests/fixtures/book.m4b, encrypted at start with a fresh key, unless
// AUDIBLE_PROOF_BOOK (an encrypted .aaxc), AUDIBLE_PROOF_KEY and AUDIBLE_PROOF_IV (hex) name one;
// AUDIBLE_PROOF_COVER is an optional cover image; AUDIBLE_PROOF_TOKEN_SECONDS how long an access
// token lasts (an hour; 125 has connect renew it within seconds). Run connect with
// CONNECT_AMAZON_API_URL=http://127.0.0.1:4712 and this worker with
// AUDIBLE_API_URL=http://127.0.0.1:4710 and AUDIBLE_ALLOW_PRIVATE_CONTENT=1; live/prove-device.ts
// walks the rest.
//
// On the Amazon port, POST /admin/enter-code plays the person entering the code, and GET
// /admin/state says what was registered, renewed and removed. On the Audible port, POST
// /admin/buy {asin} and POST /admin/sale {asin, price} change the account as Audible would, and
// GET /admin/vouchers lists every voucher it sealed, for a proof to look for where it must not be.
import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Schema } from "effect";

import { encryptInPlace } from "../src/aaxc.ts";
import { sealVoucher } from "../src/voucher.ts";
import { amazonState, answerAmazon, CUSTOMER_ID, isLive } from "./amazon.ts";

const PORT = Number(process.env.AUDIBLE_PROOF_PORT ?? "4710");
const AMAZON_PORT = Number(process.env.AUDIBLE_PROOF_AMAZON_PORT ?? "4712");
const BASE = `http://127.0.0.1:${PORT}`;

/** The book as Audible serves it, and its key: one given, or the fixture sealed now. */
const theBook = async () => {
  const given = process.env.AUDIBLE_PROOF_BOOK;
  if (given !== undefined && given !== "") {
    return {
      book: await readFile(given),
      iv: Buffer.from(process.env.AUDIBLE_PROOF_IV ?? "", "hex"),
      key: Buffer.from(process.env.AUDIBLE_PROOF_KEY ?? "", "hex"),
    };
  }
  const key = randomBytes(16);
  const iv = randomBytes(16);
  const folder = await mkdtemp(nodePath.join(tmpdir(), "audible-proof-"));
  const path = nodePath.join(folder, "book.aaxc");
  await copyFile(new URL("../tests/fixtures/book.m4b", import.meta.url), path);
  await encryptInPlace(path, key, iv);
  const book = await readFile(path);
  await rm(folder, { force: true, recursive: true });
  return { book, iv, key };
};

const { book, iv, key } = await theBook();
const coverFile = process.env.AUDIBLE_PROOF_COVER;
const cover =
  coverFile === undefined || coverFile === ""
    ? Buffer.from("not really a jpeg")
    : await readFile(coverFile);
const amazon = amazonState();
/** Every voucher a licence carried, in order. */
const vouchers: string[] = [];

/** The device the voucher is sealed for: the one registered with the Amazon stand-in. */
const deviceNow = () =>
  amazon.registered === undefined
    ? undefined
    : {
        customer_id: CUSTOMER_ID,
        device_serial_number: amazon.registered.serial,
        device_type: amazon.registered.type,
      };
const title = (asin: string) =>
  ({
    B0PROOF001: "Lighthouses: A Stand-in",
    B0PROOF002: "A Second Stand-in",
    B0PROOF003: "A Pre-ordered Stand-in",
    B0PROOF004: "A Stand-in To Buy",
  })[asin] ?? `Stand-in ${asin}`;

const product = (asin: string, lowest = 19.95) => ({
  asin,
  authors: [{ name: "Nobody In Particular" }],
  is_buyable: true,
  merchandising_summary:
    "<p>A book made on this machine to prove the chain.</p>",
  narrators: [{ name: "The Computer's Own Voice" }],
  plans: [],
  price: {
    credit_price: 1,
    is_credit_price_eligible: true,
    list_price: { base: 19.95, currency_code: "USD" },
    lowest_price: { base: lowest, currency_code: "USD" },
  },
  product_images: { "500": `${BASE}/covers/${asin}.jpg` },
  release_date: "2026-12-11",
  runtime_length_min: 2,
  series: [],
  title: title(asin),
});

const account = {
  library: new Set(["B0PROOF001", "B0PROOF002"]),
  preorders: new Set(["B0PROOF003"]),
  wishlist: new Map<string, number>([["B0PROOF004", 19.95]]),
};

const json = (status: number, body: unknown) => ({
  body: JSON.stringify(body),
  status,
});

type Answer = ReturnType<typeof json>;
type Body = Readonly<Record<string, unknown>>;

/** A request's JSON body, any object. */
const BodyJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The ASIN a path names, when it matches the pattern's `asin` group. */
const asinIn = (pattern: RegExp, path: string) =>
  pattern.exec(path)?.groups?.asin;

/** The library: what the account owns, one title in it, where it stopped, a download licence. */
const libraryAnswer = (
  method: string,
  path: string,
  query: URLSearchParams
): Answer | undefined => {
  const item = asinIn(/^\/1\.0\/library\/(?<asin>[A-Z0-9]{10})$/u, path);
  const licence = asinIn(
    /^\/1\.0\/content\/(?<asin>[A-Z0-9]{10})\/licenserequest$/u,
    path
  );
  if (method === "GET" && path === "/1.0/library") {
    const page = Number(query.get("page") ?? "1");
    const items =
      page === 1
        ? [...account.library].map((asin) => ({
            ...product(asin),
            origin_type: "Purchase",
            purchase_date: "2026-12-11T08:00:00Z",
            listening_status: {
              is_finished: false,
              percent_complete: 12.5,
              time_remaining_seconds: 80,
            },
          }))
        : [];
    return json(200, { items });
  }
  if (method === "GET" && item !== undefined) {
    return account.library.has(item)
      ? json(200, { item: product(item) })
      : json(404, { message: "Not found" });
  }
  if (method === "GET" && path === "/1.0/annotations/lastpositions") {
    return json(200, {
      asin_last_position_heard_annots: (query.get("asins") ?? "")
        .split(",")
        .map((asin) => ({
          asin,
          last_position_heard: {
            last_updated: "2026-12-11 08:30:00.000",
            position_ms: 12_000,
            status: "Exists",
          },
        })),
    });
  }
  if (method === "POST" && licence !== undefined) {
    return licenceAnswer(licence);
  }
  return undefined;
};

const licenceAnswer = (asin: string) => {
  if (!account.library.has(asin)) {
    return json(403, { message: "Not owned" });
  }
  const device = deviceNow();
  if (device === undefined) {
    return json(403, { message: "No device registered" });
  }
  const voucher = sealVoucher(device, asin, key, iv);
  vouchers.push(voucher);
  return json(200, {
    content_license: {
      asin,
      content_metadata: {
        chapter_info: {
          chapters: [
            { length_ms: 33_788, start_offset_ms: 0, title: "Opening" },
            {
              length_ms: 32_746,
              start_offset_ms: 33_788,
              title: "The Middle Part, Which Has A Long Title",
            },
            { length_ms: 27_773, start_offset_ms: 66_534, title: "The End" },
          ],
          runtime_length_ms: 94_308,
        },
        content_url: { offline_url: `${BASE}/cdn/${asin}.aaxc` },
      },
      drm_type: "Adrm",
      license_response: voucher,
      status_code: "Granted",
    },
  });
};

/** The store: the catalogue, one title in it, and the wishlist. */
const storeAnswer = (
  method: string,
  path: string,
  query: URLSearchParams,
  body: Body
): Answer | undefined => {
  const catalog = asinIn(
    /^\/1\.0\/catalog\/products\/(?<asin>[A-Z0-9]{10})$/u,
    path
  );
  const unwish = asinIn(/^\/1\.0\/wishlist\/(?<asin>[A-Z0-9]{10})$/u, path);
  if (method === "GET" && path === "/1.0/catalog/products") {
    const words = (
      query.get("keywords") ??
      query.get("title") ??
      ""
    ).toLowerCase();
    const products = ["B0PROOF001", "B0PROOF002", "B0PROOF004"]
      .filter((asin) => title(asin).toLowerCase().includes(words))
      .map((asin) => product(asin));
    return json(200, { products, total_results: products.length });
  }
  if (method === "GET" && catalog !== undefined) {
    return json(200, {
      product: product(catalog, account.wishlist.get(catalog) ?? 19.95),
    });
  }
  if (method === "GET" && path === "/1.0/wishlist") {
    return json(200, {
      products: [...account.wishlist].map(([asin, price]) =>
        product(asin, price)
      ),
      total_results: account.wishlist.size,
    });
  }
  if (method === "POST" && path === "/1.0/wishlist") {
    account.wishlist.set(String(body.asin), 19.95);
    return json(201, {});
  }
  if (method === "DELETE" && unwish !== undefined) {
    return account.wishlist.delete(unwish)
      ? json(204, {})
      : json(404, { message: "Not in wishlist" });
  }
  return undefined;
};

/** The account: its orders, buying, and its membership. */
const accountAnswer = (
  method: string,
  path: string,
  body: Body
): Answer | undefined => {
  if (method === "GET" && path === "/1.0/orders") {
    return json(200, {
      orders: [...account.preorders].map((asin) => ({
        date: "2026-12-01",
        items: [{ asin }],
        state: "ORDER_PENDING_PREORDER",
      })),
    });
  }
  if (method === "POST" && path === "/1.0/orders") {
    const asin = String(body.asin);
    account.library.add(asin);
    account.wishlist.delete(asin);
    return json(200, { order_id: `D01-PROOF-${asin}` });
  }
  if (method === "GET" && path === "/1.0/account/information") {
    return json(200, {
      account: {
        subscription_details: [
          {
            name: "Premium Plus",
            next_bill_amount: { base: 14.95, currency_code: "USD" },
            next_bill_date: "2027-01-11",
            status: "Active",
          },
        ],
      },
    });
  }
  return undefined;
};

const answer = (
  method: string,
  path: string,
  query: URLSearchParams,
  body: Body
) =>
  libraryAnswer(method, path, query) ??
  storeAnswer(method, path, query, body) ??
  accountAnswer(method, path, body) ??
  json(404, { message: `the stand-in has no ${method} ${path}` });

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", BASE);
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  request.on("end", () => {
    if (url.pathname.startsWith("/cdn/")) {
      response
        .writeHead(200, {
          "content-length": String(book.length),
          "content-type": "audio/vnd.audible.aaxc",
        })
        .end(book);
      return;
    }
    if (url.pathname.startsWith("/covers/")) {
      response.writeHead(200, { "content-type": "image/jpeg" }).end(cover);
      return;
    }
    const body: Body =
      chunks.length > 0
        ? Schema.decodeUnknownSync(BodyJson)(
            Buffer.concat(chunks).toString("utf-8")
          )
        : {};
    if (url.pathname === "/admin/vouchers") {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ vouchers }));
      return;
    }
    if (url.pathname === "/admin/buy") {
      account.library.add(String(body.asin));
      account.preorders.delete(String(body.asin));
      response.writeHead(204).end();
      return;
    }
    if (url.pathname === "/admin/sale") {
      account.wishlist.set(String(body.asin), Number(body.price));
      response.writeHead(204).end();
      return;
    }
    // An access token the Amazon stand-in issued and still takes; anything else is refused.
    if (!isLive(amazon, request.headers["x-amz-access-token"])) {
      response
        .writeHead(401, { "content-type": "application/json" })
        .end(JSON.stringify({ message: "Unauthorized" }));
      return;
    }
    const { body: out, status } = answer(
      request.method ?? "GET",
      url.pathname,
      url.searchParams,
      body
    );
    process.stdout.write(
      `${request.method} ${url.pathname}${url.search} -> ${status}\n`
    );
    response
      .writeHead(status, { "content-type": "application/json" })
      .end(status === 204 ? undefined : out);
  });
});
server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`stand-in Audible on ${BASE}\n`);
});

const amazonServer = createServer((request, response) => {
  void answerAmazon(amazon)(request, response);
});
amazonServer.listen(AMAZON_PORT, "127.0.0.1", () => {
  process.stdout.write(
    `stand-in Amazon device API on http://127.0.0.1:${AMAZON_PORT}\n`
  );
});
