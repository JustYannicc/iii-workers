// The pinned engine rewrites its configuration as YAML on registration.
// Parse only the bounded files passed through stdin by the locked installer.
import { readFileSync } from "node:fs";

import { isMap, isScalar, parseDocument, visit } from "yaml";

const floats = new Set([
  "sampling_ratio",
  "logs_sampling_ratio",
  "memory_low_watermark_ratio",
  "threshold",
]);
// Use the decimal forms shared by the installer and serde_yaml. In
// particular, iii reads 00 as a string and unquoted 0b10 as an integer.
const decimal = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u;
const count = /^(?:0|[1-9][0-9]*)$/u;
const ratio = /^(?:0|1)(?:\.0)?$/u;
const radix = /^[+-]?0(?:b[01]+|o[0-7]+|x[0-9a-fA-F]+)$/u;

function checkKey(text, key) {
  // libyaml requires the colon on the same line within 1024 characters.
  // Leave room for six-character escapes in the installer's JSON output.
  const [start, end] = key.range;
  const colon = text.indexOf(":", end);
  if (
    key.value.length > 160 ||
    colon < end ||
    colon - start > 1024 ||
    /[\r\n]/u.test(text.slice(start, colon)) ||
    !/^ *$/u.test(text.slice(end, colon))
  ) {
    throw new Error("Invalid configuration key layout");
  }
}

const entries = JSON.parse(readFileSync(0, "utf8"));
const result = entries.map(([file, text]) => {
  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  if (
    doc.errors.length ||
    doc.warnings.length ||
    doc.directives.yaml.version !== "1.2" ||
    !isMap(doc.contents)
  ) {
    throw new Error("Invalid engine configuration");
  }
  visit(doc, {
    Node(_, node, path) {
      // iii reads the whole document, including metadata, with serde_yaml's
      // 128-container recursion limit. Count map pairs in our bound too.
      if (path.length > 128) {
        throw new Error("Configuration nesting too deep");
      }
      if (node.anchor || node.tag) throw new Error("Unexpected YAML node");
      if (!isScalar(node)) return;
      const { source, type, value } = node;
      if (file === "iii-observability.yaml" && type === "PLAIN") {
        // This includes keys and list elements in optional metadata.
        if (radix.test(source ?? "")) throw new Error("Quote numeric strings");
        if (typeof value === "number" && !decimal.test(source ?? "")) {
          throw new Error("Invalid numeric spelling");
        }
      }
      if (typeof value !== "number") return;
      if (
        !Number.isFinite(value) ||
        Math.abs(value) > Number.MAX_SAFE_INTEGER
      ) {
        throw new Error("Invalid configuration number");
      }
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string") {
        throw new Error("Invalid configuration key");
      }
      if (file !== "iii-observability.yaml") return;
      checkKey(text, pair.key);
      // Check the token before a rounded or underflowed number can look
      // like an exact zero or one. Only the stock and managed rates apply.
      if (
        pair.key.value === "sampling_ratio" ||
        pair.key.value === "logs_sampling_ratio"
      ) {
        if (!isScalar(pair.value) || !ratio.test(pair.value.source ?? "")) {
          throw new Error("Invalid sampling ratio");
        }
      }
      // JSON.stringify would erase the distinction between 1000.0 and
      // 1000. The engine refuses the former in an integer field at boot.
      if (
        isScalar(pair.value) &&
        typeof pair.value.value === "number" &&
        !floats.has(pair.key.value) &&
        !count.test(pair.value.source ?? "")
      ) {
        throw new Error("Expected an unsigned configuration integer");
      }
    },
  });
  const entry = doc.toJS({ maxAliasCount: 0 });
  if (file !== entry.id + ".yaml") {
    throw new Error("Unexpected configuration id");
  }
  return entry.id === "iii-observability" ? entry : null;
});
process.stdout.write(JSON.stringify(result.filter(Boolean)));
