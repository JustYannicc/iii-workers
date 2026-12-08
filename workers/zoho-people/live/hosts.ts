/* oxlint-disable promise/prefer-await-to-callbacks, prefer-destructuring, typescript/no-unsafe-type-assertion, typescript/no-unsafe-call, typescript/no-unsafe-return -- a test-only patch of node's callback-style dns.lookup and overloaded tls.connect, which have no safe typing to keep. */
// For the live proof only, loaded with `node --import`: names under zoho.test reach the fake Zoho
// on this machine. Connect's addresses are HTTPS on port 443, which an ordinary user may not
// listen on, so connections to those names go to the fake's port instead (ZOHO_TEST_PORT, 49443
// unless given). Nothing else is changed: every other name resolves and connects as usual.
import dns from "node:dns";
import tls from "node:tls";

const PORT = Number(process.env.ZOHO_TEST_PORT ?? "49443");
// check-public: allow-next-line a reserved name for tests, nobody's machine
const SUFFIX = ".zoho.test";

const ours = (name: unknown): boolean =>
  typeof name === "string" && name.endsWith(SUFFIX);

type Lookup = typeof dns.lookup;
const lookup: Lookup = dns.lookup;
const patched = ((
  hostname: string,
  options: unknown,
  callback?: (...args: unknown[]) => void
) => {
  const done = typeof options === "function" ? options : callback;
  if (ours(hostname) && done !== undefined) {
    const all =
      typeof options === "object" &&
      options !== null &&
      Reflect.get(options, "all") === true;
    process.nextTick(() => {
      if (all) {
        done(null, [{ address: "127.0.0.1", family: 4 }]);
      } else {
        done(null, "127.0.0.1", 4);
      }
    });
    return;
  }
  Reflect.apply(lookup, dns, [hostname, options, callback].filter(Boolean));
}) as Lookup;
dns.lookup = patched;

const connect = tls.connect;
tls.connect = ((...args: unknown[]) => {
  const [options] = args;
  if (
    typeof options === "object" &&
    options !== null &&
    (ours(Reflect.get(options, "servername")) ||
      ours(Reflect.get(options, "host")))
  ) {
    return Reflect.apply(connect, tls, [
      { ...options, host: "127.0.0.1", port: PORT },
      ...args.slice(1),
    ]);
  }
  return Reflect.apply(connect, tls, args);
}) as typeof tls.connect;
