// A fake of the Admin SDK (Directory, Reports, Data Transfer) for the stand-in
// (packages/google-suite/live): one made-up Workspace, the same for every account. It answers
// each request the tests describe with the answer they give, in the shapes Google documents, so
// `live/calls.ts` can call every function once on a real engine. Anything else is a 404.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { devices } from "../tests/cases/devices.ts";
import { people } from "../tests/cases/people.ts";
import { reports } from "../tests/cases/reports.ts";
import { workspace } from "../tests/cases/workspace.ts";

const answers = new Map<string, unknown>([
  ...[...people, ...workspace, ...devices, ...reports].map(
    (each): [string, unknown] => [
      `${each.sent.method} ${each.sent.path}`,
      each.answer ?? null,
    ]
  ),
  // The printing functions read the customer's id first.
  [
    "GET /admin/directory/v1/customers/my_customer",
    { customerDomain: "example.com", id: "C01abc", language: "en" },
  ],
]);

const fake: Fake = {
  answer: (sent) => {
    const key = `${sent.method} ${sent.path}`;
    return answers.has(key)
      ? { body: answers.get(key), status: 200 }
      : {
          body: { error: { code: 404, message: `The fake has no ${key}.` } },
          status: 404,
        };
  },
  service: "google-admin",
};
export default fake;
