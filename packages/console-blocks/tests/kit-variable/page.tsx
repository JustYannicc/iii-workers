// A page whose own rule, outside <Blocks>, names a variable only the kit declares, for
// tests/build.test.ts.
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";

export const Page = () => (
  <>
    <p className="mine">Outside the blocks</p>
    <Blocks>
      <Button>Save</Button>
    </Blocks>
  </>
);
