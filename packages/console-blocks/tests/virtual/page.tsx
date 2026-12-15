// A page that imports a module a plugin serves from a namespace of its own, and a file the build
// injects, for tests/build.test.ts.
import { Blocks } from "console-blocks/react";
import { Badge } from "console-blocks/ui/badge";
import { label } from "virtual:label";

export const Page = () => (
  <Blocks>
    <Badge className="mx-3">{label}</Badge>
  </Blocks>
);
