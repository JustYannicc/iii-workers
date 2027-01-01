import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { fetchDataset, getDataset, searchDatasets } from "../src/contracts.ts";
import { csvRows } from "../src/csv.ts";
import { isPublicUrl } from "../src/source.ts";
import { failure, run, success } from "./stand-in.ts";
import type { Sent } from "./stand-in.ts";

const dataset = (url: string, format = "CSV") => ({
  accrual_periodicity:
    "http://publications.europa.eu/resource/authority/frequency/DAILY",
  description: { de: "Hunde der Stadt", en: "", fr: "", it: "" },
  keywords: { de: ["hunde"], en: ["dogs"] },
  license_title: "Open use. Must provide the source.",
  metadata_modified: "2026-10-12T10:52:24",
  name: "hundebestand",
  organization: {
    name: "kanton-basel-stadt",
    title: { de: "Kanton Basel-Stadt" },
  },
  resources: [
    {
      format: "PDF",
      id: "doc",
      title: { de: "Beschreibung" },
      url: "https://example.org/doc.pdf",
    },
    { byte_size: 120, format, id: "rows", title: { de: "Daten" }, url },
  ],
  title: { de: "Hundebestand", en: "Dogs" },
});

const CSV =
  'Jahr;Rasse;Name\n2025;Labrador;"Bello; der Gute"\n2026;Mischling;Luna\n2026;Labrador;Rex\n2026;labrador;Max\n2026;Pudel;Fifi\n';

const answers = (url: string, file: string, format?: string) => (sent: Sent) =>
  sent.url.pathname.endsWith("/package_show")
    ? { json: { result: dataset(url, format) } }
    : { text: file };

test("search sends the publisher and format as filters and picks the language asked", async () => {
  const { result, sent } = await run(
    call(searchDatasets, {
      format: "csv",
      publisher: "kanton-basel-stadt",
      query: "Hunde",
    }),
    () => ({
      json: {
        result: {
          count: 1,
          results: [dataset("https://data.bs.ch/a.csv")],
        },
      },
    })
  );
  assert.equal(
    sent[0]?.url.searchParams.get("fq"),
    'organization:"kanton-basel-stadt" AND res_format:"CSV"'
  );
  const [found] = success(result).datasets;
  assert.equal(found?.title, "Dogs");
  assert.equal(found?.description, "Hunde der Stadt");
  assert.equal(found?.publisher, "Kanton Basel-Stadt");
  assert.deepEqual(found?.keywords, ["dogs"]);
  assert.deepEqual(found?.formats, ["PDF", "CSV"]);
});

test("a dataset is described with its files and which of them become rows", async () => {
  const { result } = await run(
    call(getDataset, { id: "hundebestand" }),
    () => ({
      json: { result: dataset("https://data.bs.ch/a.csv") },
    })
  );
  const described = success(result);
  assert.equal(described.updated_every, "DAILY");
  assert.deepEqual(
    described.resources.map((each) => [each.id, each.readable]),
    [
      ["doc", false],
      ["rows", true],
    ]
  );
});

test("an unknown dataset is NotFound", async () => {
  const { result } = await run(call(getDataset, { id: "nothing" }), () => ({
    json: { error: { message: "Not found" }, success: false },
    status: 404,
  }));
  assert.equal((failure(result) as { _tag: string })._tag, "NotFound");
});

test("fetch reads the first readable file, filters, picks columns, and caps rows by setting", async () => {
  const { result } = await run(
    call(fetchDataset, {
      columns: ["Name"],
      dataset: "hundebestand",
      limit: 100,
      where: { Rasse: "LABRADOR" },
    }),
    answers("https://data.bs.ch/a.csv", CSV),
    { most_rows: 2 }
  );
  const page = success(result);
  assert.equal(page.resource.id, "rows");
  assert.equal(page.total, 3);
  // Three match; the setting lets two out, whatever the call asked for.
  assert.deepEqual(page.rows, [{ Name: "Bello; der Gute" }, { Name: "Rex" }]);
});

test("a filter on a column the file doesn't have is NotFound, not zero rows", async () => {
  const { result } = await run(
    call(fetchDataset, { dataset: "hundebestand", where: { rasse: "Pudel" } }),
    answers("https://data.bs.ch/a.csv", CSV)
  );
  const refused = failure(result);
  assert.equal(refused._tag, "NotFound");
  assert.match(
    "what" in refused ? refused.what : "",
    /it has Jahr, Rasse, Name/u
  );
});

test("a column that only a late row has is named, and can be filtered by", async () => {
  const rows = Array.from({ length: 150 }, (_, index) =>
    index === 149 ? { late: "yes", name: "last" } : { name: String(index) }
  );
  const answer = answers(
    "https://data.bs.ch/a.json",
    JSON.stringify(rows),
    "JSON"
  );
  const [all, one] = await Promise.all([
    run(call(fetchDataset, { dataset: "hundebestand" }), answer),
    run(
      call(fetchDataset, { dataset: "hundebestand", where: { late: "yes" } }),
      answer
    ),
  ]);
  assert.deepEqual(success(all.result).columns, ["name", "late"]);
  assert.equal(success(one.result).total, 1);
});

test("fetch reads GeoJSON features as rows with their geometry", async () => {
  const geojson = JSON.stringify({
    features: [
      {
        geometry: { coordinates: [8.5, 47.3], type: "Point" },
        properties: { name: "A" },
        type: "Feature",
      },
    ],
    type: "FeatureCollection",
  });
  const { result } = await run(
    call(fetchDataset, { dataset: "hundebestand" }),
    answers("https://data.bs.ch/a.geojson", geojson, "GeoJSON")
  );
  assert.deepEqual(success(result).rows[0], {
    geometry: { coordinates: [8.5, 47.3], type: "Point" },
    name: "A",
  });
});

test.each([
  ["PK\u0003\u0004\u0014\u0000\u0000table.csv;x", "a ZIP archive"],
  ["\u001F\uFFFD\u0008\u0000table.csv", "a compressed or binary file"],
  ["<!DOCTYPE html>\n<title>Moved</title>", "a web page"],
])(
  "fetch refuses a file that is not what the catalogue calls it: %#",
  async (file, kind) => {
    const { result } = await run(
      call(fetchDataset, { dataset: "hundebestand" }),
      answers("https://data.bs.ch/a.csv", file)
    );
    const refused = failure(result);
    assert.equal(refused._tag, "UnreadableFormat");
    const format = "format" in refused ? refused.format : "";
    assert.ok(format.startsWith(kind), format);
    assert.match(format, /the catalogue calls it CSV/u);
  }
);

test("fetch refuses a file at a private address and never asks for it", async () => {
  const { result, sent } = await run(
    call(fetchDataset, { dataset: "hundebestand" }),
    // check-public: allow-next-line made-up address the guard is tested on
    answers("http://100.101.102.103:3111/secret.csv", CSV)
  );
  assert.equal((failure(result) as { _tag: string })._tag, "UnreadableFormat");
  assert.equal(sent.length, 1);
});

test("fetch refuses a public-looking name that resolves to the machine itself", async () => {
  const { result, sent } = await run(
    call(fetchDataset, { dataset: "hundebestand" }),
    answers("https://loopback.example.org/a.csv", CSV)
  );
  assert.equal((failure(result) as { _tag: string })._tag, "UnreadableFormat");
  assert.equal(sent.length, 1);
});

test("fetch refuses a file larger than the setting allows", async () => {
  const { result } = await run(
    call(fetchDataset, { dataset: "hundebestand" }),
    answers("https://data.bs.ch/a.csv", "x".repeat(1_100_000))
  );
  assert.equal((failure(result) as { _tag: string })._tag, "TooLarge");
});

test("only public web addresses pass", () => {
  for (const link of [
    "https://data.bs.ch/a.csv",
    "http://www.bfs.admin.ch/x.json",
    // check-public: allow-next-line made-up address the guard is tested on
    "https://8.8.8.8/a.csv",
  ]) {
    assert.equal(isPublicUrl(link), true, link);
  }
  for (const link of [
    "http://localhost/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    // check-public: allow-next-line made-up address the guard is tested on
    "http://[::ffff:127.0.0.1]/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://[::ffff:a00:1]/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://[64:ff9b::7f00:1]/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://224.0.0.1/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://localhost./a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://foo.local./a.csv",
    "http://127.0.0.1/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://192.168.1.2/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://100.64.0.1/a.csv",
    "http://[::1]/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "http://engine/a.csv",
    // check-public: allow-next-line made-up address the guard is tested on
    "https://engine.tail1234.ts.net/a.csv",
    "file:///etc/passwd",
  ]) {
    assert.equal(isPublicUrl(link), false, link);
  }
});

test("CSV with quotes, a byte-order mark and CRLF", () => {
  assert.deepEqual(
    csvRows(`${String.fromCodePoint(0xfe_ff)}a,b\r\n"1,5","say ""hi"""\r\n2,3`),
    {
      columns: ["a", "b"],
      rows: [
        { a: "1,5", b: 'say "hi"' },
        { a: "2", b: "3" },
      ],
    }
  );
});
