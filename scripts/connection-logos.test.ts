// A row of the Connections page has a bundled mark or a page its site icon is fetched from; one
// with neither fails, and the failure names the fix.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished, test } from "vitest";

import {
  byHandOf,
  connectionLogoProblems,
  declaredLogoProblems,
  hasLogo,
  networksOf,
} from "./connection-logos.ts";

const root = path.join(import.meta.dirname, "../workers");
const nothing = {
  connections: { needs: [] },
  name: "acme",
  networks: [],
  services: [],
};

test("a mark, an entry's site or a description's public vendor_site is a logo; a guess is not", () => {
  assert.ok(hasLogo({ id: "github" }));
  assert.ok(hasLogo({ id: "luma-feed" }));
  assert.ok(hasLogo({ id: "acme", vendor_site: "https://acme.example.org/" }));
  for (const vendor_site of [
    undefined,
    "http://acme.example.org",
    "https://{site}.example.org",
    "https://127.0.0.1/",
  ]) {
    assert.equal(hasLogo({ id: "acme", vendor_site }), false, vendor_site);
  }
});

test("each kind of row without a logo fails with the fix, and a worker without needs has no row", () => {
  assert.deepEqual(connectionLogoProblems(nothing), []);
  const problems = connectionLogoProblems({
    connections: { needs: ["account"] },
    name: "acme",
    networks: [{ id: "acme-chat" }],
    services: [{ id: "acme-mail" }],
  });
  assert.deepEqual(
    problems.map((problem) => problem.split(" has no logo")[0]),
    ["the service acme-mail", "the network acme-chat", "the worker acme"]
  );
  for (const problem of problems) {
    assert.match(problem, /Fix: .*src\/services\.ts.*vendor_site/u);
  }
  // Its own service's page serves the worker's row too.
  assert.deepEqual(
    connectionLogoProblems({
      ...nothing,
      connections: { needs: ["account"] },
      services: [{ id: "acme", vendor_site: "https://acme.example.org/" }],
    }),
    []
  );
});

test("the networks a worker signs in by steps and the services registered by hand are found", async () => {
  const networks = await networksOf(
    path.join(root, "messages-bridges"),
    "messages-bridges"
  );
  const ids = new Set(networks.map(({ id }) => id));
  for (const network of ["signal", "twitter", "whatsapp"]) {
    assert.ok(ids.has(`messages-bridges-${network}`), network);
  }
  const byHand = await byHandOf(path.join(root, "aws"));
  assert.deepEqual(
    byHand.map(({ id }) => id),
    ["aws"]
  );
});

test("a file that starts a worker is never imported: a check must not connect to an engine", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "connection-logos-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true });
  });
  const starts =
    'throw new Error("started");\n// registerService\nrunMain();\n';
  mkdirSync(path.join(dir, "src/networks"), { recursive: true });
  writeFileSync(path.join(dir, "src/index.ts"), starts);
  writeFileSync(path.join(dir, "src/networks/index.ts"), starts);
  assert.deepEqual(await byHandOf(dir), []);
  assert.deepEqual(await networksOf(dir, "acme"), []);
});

test("a deployment's declared services are judged by their logo, their id and their page", () => {
  const file = JSON.stringify({
    services: [
      { description: { id: "notion", name: "Notion" }, owner: "mcp-client" },
      { description: { id: "dns" }, logo: "cloudflare" },
      { description: { id: "acme" }, logo: "no-such-mark" },
    ],
  });
  const problems = declaredLogoProblems(file);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /^the declared service acme has no logo/u);
});
