// Connect's pages in iii's console, built by build.mjs into dist/page.js and served by consolePage in
// src/index.ts. Every registration goes through `host`, so a hot reload or a disconnect takes it
// away again. The console runs this on every visit, so it only registers the pages and takes a
// sign-in's tab that came back: the pages themselves are page-body.tsx, loaded when one is opened.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { Bot, Plug } from "lucide-react";

import type { WhichPage } from "./src/connect-page.tsx";
import { CONNECTIONS_PAGE, openWhenBack } from "./src/open-when-back.ts";

const BODY = "connect/page-body.js";

export default function setup(host: Host) {
  const Connections = pageFromModule<WhichPage>(host, BODY, {
    description: "Outside services iii uses on your behalf",
    icon: <Plug size={16} />,
    title: "Connections",
  });
  const CodingAgents = pageFromModule<WhichPage>(host, BODY, {
    icon: <Bot size={16} />,
    title: "Coding agents",
  });
  host.pages.register({
    configurationId: "connect",
    // Page ids are one namespace across every worker's pages: gateway's Models page is "accounts".
    id: CONNECTIONS_PAGE,
    render: (props) => <Connections {...props} which="connections" />,
    title: "Connections",
  });
  host.pages.register({
    id: "connect-coding-agents",
    render: (props) => <CodingAgents {...props} which="agents" />,
    title: "Coding agents",
  });
  openWhenBack(window, host.panels);
}
