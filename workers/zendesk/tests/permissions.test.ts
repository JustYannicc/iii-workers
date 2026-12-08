// What iii-permissions.yaml opens to agents is exactly what changes nothing: every readOnly
// function, and no function that writes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  apiRead,
  apiWrite,
  updateOAuthClient,
  updateApiToken,
  renewOAuthClientSecret,
  changePassword,
  createApiToken,
  createOAuthClient,
  deleteApiToken,
  deleteOAuthClient,
  getBilling,
  getReport,
  listApiTokens,
  listConversations,
  listOAuthClients,
  listOAuthTokens,
  placeCall,
  readApp,
  replyToConversation,
  revokeOAuthToken,
  setUpTwoFactor,
  storeWebhookSecret,
  ticketViewers,
  applyMacro,
  createComment,
  createTicket,
  createUpload,
  downloadAttachment,
  getMe,
  getTicket,
  getUser,
  listComments,
  listMacros,
  listTicketFields,
  listTickets,
  listViews,
  search,
  updateTicket,
  viewTickets,
} from "../src/contracts.ts";

const contracts: readonly { readonly id: string }[] = [
  apiRead,
  apiWrite,
  updateOAuthClient,
  updateApiToken,
  renewOAuthClientSecret,
  changePassword,
  createApiToken,
  createOAuthClient,
  deleteApiToken,
  deleteOAuthClient,
  getBilling,
  getReport,
  listApiTokens,
  listConversations,
  listOAuthClients,
  listOAuthTokens,
  placeCall,
  readApp,
  replyToConversation,
  revokeOAuthToken,
  setUpTwoFactor,
  storeWebhookSecret,
  ticketViewers,
  applyMacro,
  createComment,
  createTicket,
  createUpload,
  downloadAttachment,
  getMe,
  getTicket,
  getUser,
  listComments,
  listMacros,
  listTicketFields,
  listTickets,
  listViews,
  search,
  updateTicket,
  viewTickets,
];

await test("agents may call every read without approval and no write", async () => {
  const file = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = new Set(
    [...file.matchAll(/^ {2}- (?<id>zendesk::[a-z:-]+)$/gmu)].map(
      (line) => line.groups?.id
    )
  );
  const reads = new Set(
    contracts
      .filter((contract) => Reflect.get(contract, "readOnly") === true)
      .map((contract) => contract.id)
  );
  assert.deepEqual(open, reads);
  assert.match(file, /^ {2}- "!zendesk::on-config-change"$/mu);
});
