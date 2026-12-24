// oxlint-disable promise/prefer-await-to-callbacks, node/callback-return -- a connection's `lookup` option takes Node's callback-style dns.lookup
// The check of `checkAddress` once more, as a connection is made: the address looked at is the one
// connected to, so a name that answers a public address first and a private one next leads nowhere.
// For a worker that makes its own requests (undici's `connect: { lookup: publicLookup }`). Node
// asks no lookup for an address written as a number: `checkAddress` refuses those before.
import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";

import { isPrivateAddress } from "./index.ts";

/** Node's name lookup for a connection, refusing a name when any address it answers is not public. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(
    hostname,
    { all: true, family: options.family ?? 0 },
    (error, addresses) => {
      if (error !== null) {
        callback(error, "");
        return;
      }
      const [first] = addresses;
      if (
        first === undefined ||
        addresses.some(({ address }) => isPrivateAddress(address))
      ) {
        callback(new Error(`${hostname} answers no public address`), "");
        return;
      }
      if (options.all === true) {
        callback(null, addresses);
        return;
      }
      callback(null, first.address, first.family);
    }
  );
};
