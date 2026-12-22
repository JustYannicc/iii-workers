// Each entry registers one http::on-request observer. Account management lives
// on the Connections page in iii's console.
import {
  agentKeyMadePage,
  agentKeyPage,
  callbackPage,
  deliverAllowPage,
  deliverPage,
  linkPage,
  markerPage,
  mcpCallbackPage,
  pickPage,
  startPage,
} from "./contracts.ts";

export const PAGE_ROUTES = [
  { method: "GET", page: startPage, path: "/connect/start" },
  // A form of connect's own posts what a link may not start: see own-form.ts.
  { method: "POST", page: startPage, path: "/connect/start" },
  { method: "GET", page: callbackPage, path: "/connect/callback" },
  { method: "POST", page: linkPage, path: "/connect/link" },
  { method: "GET", page: deliverPage, path: "/connect/deliver" },
  { method: "POST", page: deliverAllowPage, path: "/connect/deliver" },
  { method: "GET", page: agentKeyPage, path: "/connect/agents/new" },
  { method: "POST", page: agentKeyMadePage, path: "/connect/agents/new" },
  { method: "GET", page: mcpCallbackPage, path: "/connect/mcp/callback" },
  { method: "GET", page: pickPage, path: "/connect/pick" },
  { method: "GET", page: markerPage, path: "/connect/marker" },
] as const;
