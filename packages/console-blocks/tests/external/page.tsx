import { served } from "a-module-the-console-serves";
// A page that imports a module its console serves (`extraExternal`), for tests/build.test.ts:
// the kit's bundle of the page, made to read its class names, leaves it out as the build does.
import { Blocks } from "console-blocks/react";
import { Badge } from "console-blocks/ui/badge";

export const Page = () => (
  <Blocks>
    <Badge className="mx-2">{served}</Badge>
  </Blocks>
);
