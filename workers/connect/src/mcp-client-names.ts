// Where connect keeps the bearer of a client of iii's MCP door: a name made from the client's id
// alone, so the page can say where to copy it from without any answer carrying a secret's name.
// Nothing here needs Node, so connect's page imports it too.

/** The secret store's name for a client's bearer, from the client's id. */
export const bearerName = (id: string) =>
  `MCP_SERVER_CLIENT_${id.toUpperCase().replaceAll("-", "_")}_TOKEN`;
