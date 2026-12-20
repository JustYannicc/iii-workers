import { defineService } from "connect/service";

import manifest from "../package.json" with { type: "json" };

export const home = "https://nebula.tv";
export const login = "/login";

export const web = defineService({
  api: { base_url: home },
  auth: { site: manifest.name, type: "web_session" },
  id: manifest.name,
  name: "Nebula",
});
