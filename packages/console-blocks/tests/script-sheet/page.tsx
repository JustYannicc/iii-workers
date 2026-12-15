// A page that imports a sheet of its own from its script, as well as its styles.css.
import "./extra.css";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";

export const Page = () => (
  <Blocks>
    <Button>Save</Button>
  </Blocks>
);
