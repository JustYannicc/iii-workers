// The Sample Service page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. It only registers the page, since the console runs it on
// every visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Plug } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    id: "sample-service-items",
    render: pageFromModule(host, "sample-service/page-body.js", {
      // The service's own logo comes with the page: the catalogue of logos is part of it.
      icon: <Plug size={16} />,
      title: "Sample Service",
    }),
    title: "Sample Service",
  });
}
