// A page on the kit outside any worker of this repository, for tests/build.test.ts.
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";

import { UsageCard } from "./components/usage-card.tsx";

export const Page = () => (
  <Blocks>
    <main className="grid gap-3">
      <UsageCard used={3} />
      <Button>Open</Button>
    </main>
  </Blocks>
);
