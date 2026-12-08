// Atlassian on this machine with the fake Service Management behind it, for proving the worker
// on an engine with no real account.
//   node workers/jira-service-management/tests/stand-in.ts 4610
// then run connect and this worker with ATLASSIAN_STAND_IN=http://127.0.0.1:4610.
import { serveStandIn } from "atlassian/stand-in";

import { fakeServiceManagement } from "./fake-service-management.ts";

serveStandIn(Number(process.argv[2] ?? "4610"), fakeServiceManagement().answer);
