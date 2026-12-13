import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  assemble,
  byWorker,
  parseWorkerFile,
  readOnBehalf,
  serialize,
  writeOnBehalf,
} from "./on-behalf-files.ts";

const shop = {
  backlog: ["shop::tidy"],
  exits: [{ id: "shop::gone", to: "deleted", why: "the shop dropped it" }],
  sendsOrSpends: { "shop::pay": "charges the person" },
};

await test("a worker's file holds its sendsOrSpends, backlog and exits", () => {
  assert.deepEqual(parseWorkerFile("shop", JSON.stringify(shop)), shop);
  assert.deepEqual(parseWorkerFile("shop", "{}"), {
    backlog: [],
    exits: [],
    sendsOrSpends: {},
  });
});

await test("a worker's file refuses another worker's id, one listed twice, and an exit going nowhere", () => {
  assert.throws(
    () => parseWorkerFile("shop", JSON.stringify({ backlog: ["mail::send"] })),
    /scripts\/on-behalf\/shop\.json lists mail::send, which is not shop's/u
  );
  assert.throws(
    () =>
      parseWorkerFile(
        "shop",
        JSON.stringify({ exits: [{ id: "mail::a", to: "deleted", why: "x" }] })
      ),
    /not shop's/u
  );
  assert.throws(
    () =>
      parseWorkerFile(
        "shop",
        JSON.stringify({
          backlog: ["shop::pay"],
          sendsOrSpends: { "shop::pay": "x" },
        })
      ),
    /under both sendsOrSpends and backlog/u
  );
  assert.throws(() =>
    parseWorkerFile(
      "shop",
      JSON.stringify({ exits: [{ id: "shop::a", to: "somewhere", why: "x" }] })
    )
  );
});

await test("the files assemble into the one baseline and list of exits the ratchet judges", () => {
  const mail = { backlog: ["mail::label"] };
  assert.deepEqual(
    assemble([
      ["mail", JSON.stringify(mail)],
      ["shop", JSON.stringify(shop)],
    ]),
    {
      baseline: {
        backlog: { mail: ["mail::label"], shop: ["shop::tidy"] },
        sendsOrSpends: { shop: { "shop::pay": "charges the person" } },
      },
      exits: shop.exits,
    }
  );
});

await test("a file is written in one order, one entry per line, and reads back as it was", () => {
  const text = serialize({
    backlog: ["shop::z", "shop::a"],
    exits: shop.exits,
    sendsOrSpends: { "shop::y": "b", "shop::b": "a" },
  });
  assert.equal(
    text,
    `{
  "sendsOrSpends": {
    "shop::b": "a",
    "shop::y": "b"
  },
  "backlog": [
    "shop::a",
    "shop::z"
  ],
  "exits": [
    {"id":"shop::gone","to":"deleted","why":"the shop dropped it"}
  ]
}
`
  );
  assert.deepEqual(parseWorkerFile("shop", text ?? ""), {
    backlog: ["shop::a", "shop::z"],
    exits: shop.exits,
    sendsOrSpends: { "shop::b": "a", "shop::y": "b" },
  });
  assert.equal(
    serialize({ backlog: [], exits: [], sendsOrSpends: {} }),
    undefined
  );
});

await test("the folder is written per worker: a worker left with nothing loses its file, exits stay with their worker", () => {
  const root = mkdtempSync(path.join(tmpdir(), "on-behalf-files-"));
  try {
    writeOnBehalf(root, {
      baseline: {
        backlog: { mail: ["mail::label"], shop: ["shop::tidy"] },
        sendsOrSpends: { shop: { "shop::pay": "charges the person" } },
      },
      exits: shop.exits,
    });
    const mailFile = path.join(root, "scripts/on-behalf/mail.json");
    const shopFile = path.join(root, "scripts/on-behalf/shop.json");
    assert.ok(existsSync(mailFile));
    assert.deepEqual(
      parseWorkerFile("shop", readFileSync(shopFile, "utf-8")),
      shop
    );

    // mail's last entry left; shop keeps only its exit.
    writeOnBehalf(root, {
      baseline: { backlog: {}, sendsOrSpends: {} },
      exits: shop.exits,
    });
    assert.ok(!existsSync(mailFile));
    assert.deepEqual(readOnBehalf(root), {
      baseline: { backlog: {}, sendsOrSpends: {} },
      exits: shop.exits,
    });

    // A file someone wrote by hand in another layout is read the same.
    writeFileSync(shopFile, JSON.stringify(shop));
    assert.deepEqual(byWorker(readOnBehalf(root)).get("shop"), shop);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

await test("no folder is no baseline", () => {
  const root = mkdtempSync(path.join(tmpdir(), "on-behalf-files-"));
  try {
    assert.deepEqual(readOnBehalf(root), {
      baseline: { backlog: {}, sendsOrSpends: {} },
      exits: [],
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
