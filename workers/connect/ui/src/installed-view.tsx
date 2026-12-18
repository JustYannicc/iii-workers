// Every installed worker and what it needs to be connected, below the services: so nothing
// installed is missing from the page, whether it signs in through connect, by hand, or with a key.
// A worker is named by its service when it is one, with its logo.
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { ServiceLogo } from "service-logos/react";

import type { Installed } from "./installed.ts";
import { workerName } from "./look.ts";

export const InstalledView = ({ installed }: { installed: Installed }) => (
  <Card>
    <CardHeader>
      <CardTitle>
        <h2>Every installed worker</h2>
      </CardTitle>
      <CardDescription>
        {installed.nothing === 1
          ? "1 installed worker needs nothing to be connected."
          : `${installed.nothing} installed workers need nothing to be connected.`}
      </CardDescription>
    </CardHeader>
    {installed.needing.length > 0 && (
      <CardContent>
        <ul className="flex flex-col divide-y rounded-lg border">
          {installed.needing.map((row) => (
            <li className="flex items-start gap-3 p-3" key={row.worker}>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
                <ServiceLogo decorative service={row.worker} size={24} />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {workerName(row.worker)}
                </span>
                {row.needs.map((need) => (
                  <span className="text-muted-foreground text-sm" key={need}>
                    {need}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    )}
  </Card>
);
