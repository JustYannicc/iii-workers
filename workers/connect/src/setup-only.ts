// Declared services that are set up on the server and never on the Connections page, which leaves
// them out: their key only lets another service in, so there is no account to add or to manage. A
// declaration says so itself (`setup_only`); these two were declared before it could.
const DECLARED_BEFORE: ReadonlySet<string> = new Set([
  "cloudflare-dns",
  "home-exit-node",
]);

export const isSetupOnly = (id: string): boolean => DECLARED_BEFORE.has(id);
