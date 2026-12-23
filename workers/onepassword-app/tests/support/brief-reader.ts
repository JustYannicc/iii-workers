// The same with a time limit of its own that a test can wait for.
import { serveParent } from "../../src/reader.ts";
import { standIn } from "./stand-in.ts";

serveParent(standIn, 200);
