// The aws worker's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. It only registers the page, since the console runs it on
// every visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { iconAws } from "service-logos/icons";
import { Mark } from "service-logos/mark";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "aws",
    id: "accounts",
    render: pageFromModule(host, "aws/page-body.js", {
      className: "aws-ui-shell",
      description: "Accounts and roles",
      icon: <Mark decorative logo={iconAws} size={16} />,
      title: "AWS",
    }),
    title: "AWS",
  });
}
