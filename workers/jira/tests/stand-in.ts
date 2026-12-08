// Atlassian on this machine with the fake Jira behind it, for proving the worker on an engine
// with no real account.
//   node workers/jira/tests/stand-in.ts 4610
// then run connect and this worker with ATLASSIAN_STAND_IN=http://127.0.0.1:4610.
import { serveStandIn } from "atlassian/stand-in";

import { fakeJira } from "./fake-jira.ts";

serveStandIn(Number(process.argv[2] ?? "4610"), fakeJira().answer);
