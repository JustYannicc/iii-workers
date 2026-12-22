// The stand-ins here play for a scratch engine alone: they stop before connecting to any other.
const LOCAL =
  /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?<port>\d+)(?:\/|$)/u;

/** Ends the process unless III_URL is an engine on this machine, on a port other than 49134. */
export const refuseSharedEngine = (): void => {
  const local = LOCAL.exec(process.env.III_URL ?? "");
  if (local === null || local.groups?.port === "49134") {
    console.error(
      "stand-in: set III_URL to an engine of your own on this machine, on a port other than 49134: `pnpm engine` starts one and writes it into .env. It never joins a shared engine."
    );
    process.exit(2);
  }
};
