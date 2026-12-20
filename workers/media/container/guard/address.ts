// Which addresses are not public: address-guard's own rules, copied here because this folder runs
// inside the media container on Node alone, where no package of the repository is installed. A
// test (tests/guard.test.ts) holds the two to the same answers.
import { isIP } from "node:net";

const v4 = (address: string): readonly number[] =>
  address.split(".").map(Number);

const privateV4 = (address: string): boolean => {
  const [a = 0, b = 0] = v4(address);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
};

const MAPPED = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/u;
const PUBLIC_V6 = /^[23][0-9a-f]{3}:/u;

/**
 * True for every address that is not a public one: loopback, private, link-local, carrier-grade
 * NAT (where tailnets live), multicast, reserved, and every IPv6 form that wraps an IPv4 address.
 */
export const isPrivateAddress = (address: string): boolean => {
  if (isIP(address) === 4) {
    return privateV4(address);
  }
  const lower = address.toLowerCase();
  const mapped = MAPPED.exec(lower)?.groups?.v4;
  if (mapped !== undefined) {
    return privateV4(mapped);
  }
  // Public IPv6 is 2000::/3. Of that, 2002::/16 carries an IPv4 address inside (6to4) and
  // 2001:db8::/32 is for documentation. Everything else is not a public site.
  return (
    !PUBLIC_V6.test(lower) ||
    lower.startsWith("2002:") ||
    lower.startsWith("2001:db8:") ||
    lower.startsWith("2001:0db8:")
  );
};
