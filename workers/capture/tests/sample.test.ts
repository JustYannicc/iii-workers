import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { CallFailed } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { graphemePrefix, sampleText } from "../src/sample.ts";
import { getSample, refOf, TransferFailed } from "../src/store-objects.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const ID = "0b9e3c64-6a4f-4c8e-9a51-1f1f3f2d7c10";

const readWorld = async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const { layer } = storeWorld(storage.base, storage.objects);
  const sample = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const ref = refOf(ID, "text", bytes);
    storage.objects.set(ref.key, Buffer.from(bytes));
    return await Effect.runPromise(
      Effect.provide(getSample("capture", ref), layer)
    );
  };
  return { sample, storage };
};

const hasUnpairedSurrogate = (text: string) => {
  for (let index = 0; index < text.length; index += 1) {
    const point = text.codePointAt(index) ?? 0;
    if (point >= 0xd8_00 && point <= 0xdf_ff) {
      return true;
    }
    index += point > 0xff_ff ? 1 : 0;
  }
  return false;
};

test("sampleText preserves short text and bounds long text to 8000 UTF-16 units", () => {
  const boundary = "x".repeat(8000);
  assert.equal(sampleText(boundary), boundary);

  const long = "x".repeat(8001);
  const sample = sampleText(long);
  assert.equal(sample, `${"x".repeat(3999)} … ${"x".repeat(3998)}`);
  assert.equal(sample.length, 8000);
});

test("sampleText never separates an emoji's UTF-16 surrogate pair", () => {
  const text = `${"a".repeat(3998)}😀${"b".repeat(9000)}😀${"z".repeat(3997)}`;
  const sample = sampleText(text);

  assert.equal(hasUnpairedSurrogate(sample), false);
  assert.equal(sample.length <= 8000, true);
  assert.equal(sample.startsWith("a".repeat(3998)), true);
  assert.equal(sample.endsWith("z".repeat(3997)), true);
});

test("graphemePrefix keeps flags, family emoji and combining marks intact", () => {
  const flag = "🇨🇭";
  const family = "👨‍👩‍👧‍👦";
  const accent = "q\u0301";

  assert.equal(graphemePrefix(`${"x".repeat(37)}${flag}`, 39), "x".repeat(37));
  assert.equal(
    graphemePrefix(`${"x".repeat(28)}${family}`, 39),
    `${"x".repeat(28)}${family}`
  );
  assert.equal(
    graphemePrefix(`${"x".repeat(38)}${accent}`, 39),
    "x".repeat(38)
  );
});

test("getSample matches the local sample across UTF-8 and stream chunk boundaries", async () => {
  const { sample } = await readWorld();
  const text = `${"a".repeat(65_535)}😀${"b".repeat(8000)}`;
  const preview = await sample(text);

  assert.equal(preview, sampleText(text));
  assert.equal(preview.length <= 8000, true);
  assert.equal(hasUnpairedSurrogate(preview), false);
});

test("getSample preserves text at the 8000-unit boundary and a leading BOM", async () => {
  const { sample } = await readWorld();
  const text = `\uFEFF${"🧠".repeat(3999)}`;

  assert.equal(text.length, 7999);
  assert.equal(await sample(text), text);
});

const assertMismatch = (
  exit: Exit.Exit<string, CallFailed | TransferFailed>
) => {
  assert.ok(Exit.isFailure(exit));
  if (!Exit.isFailure(exit)) {
    return;
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(failure !== undefined && failure._tag === "Fail");
  if (failure === undefined || failure._tag !== "Fail") {
    return;
  }
  assert.ok(failure.error instanceof TransferFailed);
  if (!(failure.error instanceof TransferFailed)) {
    return;
  }
  assert.equal(failure.error.reason, "mismatch");
};

test("getSample rejects a changed object hash or byte count", async () => {
  const { storage } = await readWorld();
  const original = Buffer.from(new TextEncoder().encode("short original"));
  const ref = refOf(ID, "text", original);
  storage.objects.set(ref.key, Buffer.from("changed original"));
  const { layer } = storeWorld(storage.base, storage.objects);

  assertMismatch(
    await Effect.runPromiseExit(
      Effect.provide(getSample("capture", ref), layer)
    )
  );

  const wrongLength = { ...ref, bytes: ref.bytes + 1 };
  assertMismatch(
    await Effect.runPromiseExit(
      Effect.provide(getSample("capture", wrongLength), layer)
    )
  );
});

test("getSample refuses invalid UTF-8 even when its bytes match the reference", async () => {
  const { storage } = await readWorld();
  const bytes = Buffer.from([0x66, 0x80, 0x6f]);
  const ref = refOf(ID, "text", bytes);
  storage.objects.set(ref.key, bytes);
  const { layer } = storeWorld(storage.base, storage.objects);

  assertMismatch(
    await Effect.runPromiseExit(
      Effect.provide(getSample("capture", ref), layer)
    )
  );
});
