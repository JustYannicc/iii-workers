// An app's picture: its service's logo where there is one, else what kind of thing it is.
import { Blocks as Pieces, Box, Workflow } from "lucide-react";
import { logoOf } from "service-logos";
import { ServiceLogo } from "service-logos/react";

import type { AppSummary } from "../../src/shapes.ts";

export const AppIcon = ({
  app,
  size,
}: {
  readonly app: Pick<AppSummary, "app" | "kind" | "part_of_iii">;
  readonly size: number;
}) => {
  if (!app.part_of_iii && logoOf(app.app).kind === "icon") {
    return <ServiceLogo decorative service={app.app} size={size} />;
  }
  if (app.part_of_iii) {
    return <Pieces aria-hidden className="text-muted-foreground" size={size} />;
  }
  return app.kind === "automation" ? (
    <Workflow aria-hidden size={size} />
  ) : (
    <Box aria-hidden size={size} />
  );
};
