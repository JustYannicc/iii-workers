// Home Assistant as Connect knows it: a key service at each account's own address, whose key its
// own worker reads (`read_by: "owner"`), because Connect carries HTTP requests and Home Assistant's
// API is a WebSocket that stays open. A person links the address and a long-lived token on
// Connect's Accounts page; Connect keeps the token like every other key and answers it, with the
// account's origin, only to this worker through auth::get_token. Connect takes the description
// only when whoever runs the engine lists home-assistant in CONNECT_OWNER_READS.
import { defineService } from "connect/service";

import { PROVIDER } from "./ha/connect.ts";

export const homeAssistant = defineService({
  // Connect tests the token here when it is linked, and carries Home Assistant's REST API.
  api: { base_url: "https://{site}", limits: "none" },
  // What the Connections page tells a person on this row.
  connecting: {
    key_from: {
      how: "In Home Assistant, signed in as an administrator, open your profile (bottom left), then Security, then Long-lived access tokens, Create token. It lasts ten years.",
      url: "https://www.home-assistant.io/docs/authentication/",
    },
    site_from: {
      how: "Its address over HTTPS: its Home Assistant Cloud address (it ends in ui.nabu.casa) or your own domain. A Home Assistant on your home network only: install the Tailscale add-on in Home Assistant, serve it over HTTPS, and give its tailnet name with the port.",
      url: "https://github.com/hassio-addons/addon-tailscale",
    },
  },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    read_by: "owner",
    type: "api_key",
  },
  id: PROVIDER,
  identity: {
    id: "location_name",
    name: "location_name",
    path: "/api/config",
  },
  name: "Home Assistant",
  site: {
    example: "homeassistant.example.com",
    kind: "host",
    name: "Home Assistant address (HTTPS)",
  },
});
