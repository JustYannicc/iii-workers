// A licence for a download carries the book's key and IV in a voucher, encrypted for the device
// the account registered as: AES-128-CBC under the SHA-256 of device type, device serial number,
// customer id and ASIN, its first half the key and its second the IV. This is what Audible's
// apps and the community clients do (mkb79/Audible, `aescipher.decrypt_voucher`). The key and IV
// it yields open that one book; they never leave this worker's memory.
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

/** The registration facts a voucher is encrypted for. None of them signs a request. */
export interface Device {
  readonly customer_id: string;
  readonly device_serial_number: string;
  readonly device_type: string;
}

export class BadVoucherError extends Error {
  override readonly name = "BadVoucherError";
  readonly code: "not_blocks" | "wrong_device";
  constructor(code: "not_blocks" | "wrong_device", message: string) {
    super(message);
    this.code = code;
  }
}

const HEX = /^[0-9a-f]{32}$/iu;

const sealFor = (device: Device, asin: string) => {
  const digest = createHash("sha256")
    .update(
      device.device_type +
        device.device_serial_number +
        device.customer_id +
        asin,
      "ascii"
    )
    .digest();
  return { iv: digest.subarray(16), key: digest.subarray(0, 16) };
};

/** The key and IV of one book, from its licence's voucher. */
export const openVoucher = (device: Device, asin: string, voucher: string) => {
  const seal = sealFor(device, asin);
  const sealed = Buffer.from(voucher, "base64");
  if (sealed.length === 0 || sealed.length % 16 !== 0) {
    throw new BadVoucherError(
      "not_blocks",
      "the voucher is not whole AES blocks"
    );
  }
  const decipher = createDecipheriv("aes-128-cbc", seal.key, seal.iv);
  decipher.setAutoPadding(false);
  const text = Buffer.concat([decipher.update(sealed), decipher.final()])
    .toString("latin1")
    .replace(/\0+$/u, "");
  // Usually JSON; some vouchers carry bytes after it, so the two fields are read where they are.
  const found = /^\{"key":"(?<key>[^"]+)","iv":"(?<iv>[^"]+)"/u.exec(text);
  const key = found?.groups?.key;
  const iv = found?.groups?.iv;
  if (
    key === undefined ||
    iv === undefined ||
    !HEX.test(key) ||
    !HEX.test(iv)
  ) {
    throw new BadVoucherError(
      "wrong_device",
      "the voucher did not open with this account's device: the licence was made for another registration"
    );
  }
  return {
    iv: Buffer.from(iv, "hex"),
    key: Buffer.from(key, "hex"),
  };
};

/** The reverse, for stand-ins: a voucher as Audible would seal it for this device. */
export const sealVoucher = (
  device: Device,
  asin: string,
  key: Buffer,
  iv: Buffer
) => {
  const seal = sealFor(device, asin);
  const text = Buffer.from(
    `{"key":"${key.toString("hex")}","iv":"${iv.toString("hex")}","refreshDate":"2099-01-01T00:00:00Z","removalOnExpirationDate":false}`,
    "latin1"
  );
  const padded = Buffer.concat([
    text,
    Buffer.alloc((16 - (text.length % 16)) % 16),
  ]);
  const cipher = createCipheriv("aes-128-cbc", seal.key, seal.iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString(
    "base64"
  );
};
