// The console runs this script on every visit, so it only registers the page. The page itself is
// page-body.tsx, loaded when somebody opens it: nothing here may import that.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { PackageCheck } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "package-updates",
    id: "package-updates",
    render: pageFromModule(host, "package-updates/page-body.js", {
      icon: <PackageCheck size={16} />,
      title: "Updates",
    }),
    title: "Updates",
  });
}
