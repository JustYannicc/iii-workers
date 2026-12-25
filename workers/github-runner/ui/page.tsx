// The github-runner's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. It only registers the page, since the console runs it on
// every visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Workflow } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "github-runner",
    id: "github-runner-jobs",
    render: pageFromModule(host, "github-runner/page-body.js", {
      description:
        "GitHub Actions jobs of your private repositories, on your own machine",
      icon: <Workflow size={16} />,
      title: "GitHub jobs",
    }),
    title: "GitHub jobs",
  });
}
