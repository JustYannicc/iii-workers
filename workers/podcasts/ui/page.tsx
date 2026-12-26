// The Podcasts page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. It only registers the page, since the console runs it on
// every visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Podcast } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "podcasts",
    id: "podcasts",
    render: pageFromModule(host, "podcasts/page-body.js", {
      description:
        "The podcasts iii follows for you, and their newest episodes",
      icon: <Podcast size={16} />,
      title: "Podcasts",
    }),
    title: "Podcasts",
  });
}
