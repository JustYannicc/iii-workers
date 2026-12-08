// Atlassian on this machine with the fake Confluence behind it, for proving the worker on an
// engine with no real account. The fake sees the headers connect sends for the service.
//   node workers/confluence/tests/stand-in.ts 4610
// then run connect and this worker with ATLASSIAN_STAND_IN=http://127.0.0.1:4610.
import { serveStandIn } from "atlassian/stand-in";

import { service } from "../src/service.ts";
import { fakeConfluence } from "./fake-confluence.ts";

serveStandIn(
  Number(process.argv[2] ?? "4610"),
  fakeConfluence(service.service.api.headers).answer
);
