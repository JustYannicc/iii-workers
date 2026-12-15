// A page whose sheet imports another, for tests/build.test.ts, which builds it through a link.
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";

export const Page = () => (
  <Blocks>
    <Button className="m-1">Open</Button>
  </Blocks>
);
