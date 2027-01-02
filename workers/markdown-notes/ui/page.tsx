// The notes' page in iii's console, built by build.mjs into dist/page.js and served by consolePage in
// src/index.ts. It only registers the page, since the console runs it on every visit: the page
// itself is page-body.tsx, loaded when somebody opens it.
import type { Host } from "@iii-dev/console-ui";
import { pageFromModule } from "iii-effect-ui/page-from-module";
import { NotebookText } from "lucide-react";

export default function setup(host: Host) {
  host.pages.register({
    id: "notes-versions",
    render: pageFromModule(host, "markdown-notes/page-body.js", {
      description: "Every note with its versions, and the way back to each",
      icon: <NotebookText size={16} />,
      title: "Notes",
    }),
    title: "Notes",
  });
}
