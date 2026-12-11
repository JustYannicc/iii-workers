// The decryption, on a real MP4: a short chaptered book made with ffmpeg, encrypted the way Audible
// serves AAXC, then decrypted. That the encryption matches Audible's was checked once against
// ffmpeg's own AAXC reader (`-audible_key`/`-audible_iv`), which decoded the same packets.
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test } from "node:test";

import { decryptInPlace, encryptInPlace, NotAaxcError } from "../src/aaxc.ts";
import { BadVoucherError, openVoucher, sealVoucher } from "../src/voucher.ts";

const FIXTURE = new URL("fixtures/book.m4b", import.meta.url);
const KEY = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const IV = Buffer.from("0f0e0d0c0b0a09080706050403020100", "hex");

const scratch = async () => {
  const folder = await mkdtemp(nodePath.join(tmpdir(), "audible-test-"));
  const path = nodePath.join(folder, "book");
  await copyFile(FIXTURE, path);
  return { folder, path };
};

const brandAt = (bytes: Buffer) => bytes.toString("latin1", 8, 12);

await test("an encrypted book decrypts back to the same bytes, but for the brand that says M4B", async () => {
  const { folder, path } = await scratch();
  try {
    const plain = await readFile(FIXTURE);
    await encryptInPlace(path, KEY, IV);
    const sealed = await readFile(path);
    assert.equal(sealed.length, plain.length);
    assert.notDeepEqual(sealed, plain);
    assert.equal(brandAt(sealed), "aaxc");
    assert.ok(sealed.includes(Buffer.from("aavd")), "the sample entry is aavd");

    const { samples } = await decryptInPlace(path, KEY, IV);
    assert.ok(samples > 100, `decrypted ${samples} samples`);
    const opened = await readFile(path);
    assert.equal(brandAt(opened), "M4B ");
    // Everything else is the original file, chapters and tags included.
    assert.deepEqual(opened.subarray(12), plain.subarray(12));
    assert.deepEqual(opened.subarray(0, 8), plain.subarray(0, 8));
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
});

await test("the wrong key gives other audio, not the book", async () => {
  const { folder, path } = await scratch();
  try {
    await encryptInPlace(path, KEY, IV);
    await decryptInPlace(path, Buffer.alloc(16, 7), IV);
    const opened = await readFile(path);
    const plain = await readFile(FIXTURE);
    assert.notDeepEqual(opened.subarray(12), plain.subarray(12));
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
});

await test("a file without an aavd track is refused, not changed", async () => {
  const { folder, path } = await scratch();
  try {
    await assert.rejects(decryptInPlace(path, KEY, IV), NotAaxcError);
    assert.deepEqual(await readFile(path), await readFile(FIXTURE));
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
});

const device = {
  customer_id: "amzn1.account.STANDIN",
  device_serial_number: "0123456789ABCDEF0123456789ABCDEF01234567",
  device_type: "A2CZJZGLK2JJVM",
};

await test("a voucher sealed for a device opens with that device's facts and gives the book's key", () => {
  const voucher = sealVoucher(device, "B000000001", KEY, IV);
  const opened = openVoucher(device, "B000000001", voucher);
  assert.deepEqual(opened.key, KEY);
  assert.deepEqual(opened.iv, IV);
});

await test("a voucher does not open for another device or another book", () => {
  const voucher = sealVoucher(device, "B000000001", KEY, IV);
  assert.throws(
    () =>
      openVoucher(
        { ...device, device_serial_number: "F".repeat(40) },
        "B000000001",
        voucher
      ),
    BadVoucherError
  );
  assert.throws(
    () => openVoucher(device, "B000000002", voucher),
    BadVoucherError
  );
});

await test("a sample table claiming more samples than the file holds is refused before anything is built", async () => {
  const { folder, path } = await scratch();
  try {
    await encryptInPlace(path, KEY, IV);
    const bytes = await readFile(path);
    const at = bytes.indexOf(Buffer.from("stsz"));
    assert.ok(at > 0);
    // version and flags, then a fixed sample size of 1 byte and four billion samples.
    bytes.writeUInt32BE(1, at + 8);
    bytes.writeUInt32BE(0xff_ff_ff_ff, at + 12);
    await writeFile(path, bytes);
    await assert.rejects(decryptInPlace(path, KEY, IV), NotAaxcError);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
});
