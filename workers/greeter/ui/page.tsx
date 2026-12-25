// The greeter's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. It only registers the page, since the console runs it on
// every visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Hand } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "greeter",
    id: "greeter-greeting",
    render: pageFromModule(host, "greeter/page-body.js", {
      description:
        "A greeting for a name, kept current as the greeting word changes",
      icon: <Hand size={16} />,
      title: "Greeter",
    }),
    title: "Greeter",
  });
}
