// The page itself, with a class name that page.tsx does not have.
import { Blocks } from "console-blocks/react";

const PageBody = () => (
  <Blocks>
    <main className="grid grid-cols-7">Rows</main>
  </Blocks>
);

export default PageBody;
