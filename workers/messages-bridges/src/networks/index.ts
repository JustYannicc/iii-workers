// The network modules, one line each: a network with a module gets a row on connect's page and its
// own flow choice; any other bridge still serves its chats, with the defaults.
import { resolved } from "./network.ts";
import type { Network, NetworkModule } from "./network.ts";
import { signal } from "./signal.ts";
import { telegram } from "./telegram.ts";
import { twitter } from "./twitter.ts";
import { whatsapp } from "./whatsapp.ts";

const MODULES: readonly NetworkModule[] = [whatsapp, twitter, signal, telegram];

/** A network by its id, with its module's choices or the defaults. */
export const networkOf = (network: string): Network =>
  resolved(
    network,
    MODULES.find((each) => each.network === network)
  );

/** The service id of a network's row on connect's page: the worker's name, a dash, the network. */
export const serviceIdOf = (network: string) => `messages-bridges-${network}`;
