// Registers the Inbox page with iii's console, and nothing else, since the console runs it on every
// visit: the page itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Inbox as InboxIcon } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "inbox",
    id: "inbox-queue",
    render: pageFromModule(host, "inbox/page-body.js", {
      description: "Questions, held calls, and what iii told you",
      icon: <InboxIcon size={16} />,
      title: "Inbox",
    }),
    title: "Inbox",
  });
}
