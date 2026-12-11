// CSV as Swiss publishers write it: a semicolon, comma or tab between fields, quotes around fields
// that hold one, CRLF or LF, sometimes a byte-order mark.

/** The delimiter of a header line: the most frequent of `;`, `,` and tab outside quotes. */
export const delimiterOf = (header: string): string => {
  const counts = new Map<string, number>([
    [";", 0],
    [",", 0],
    ["\t", 0],
  ]);
  let quoted = false;
  for (const char of header) {
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && counts.has(char)) {
      counts.set(char, (counts.get(char) ?? 0) + 1);
    }
  }
  return [...counts.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? ",";
};

const BYTE_ORDER_MARK = 0xfe_ff;

/** Every record of a CSV text as its fields, the header first. */
export const parseCsv = (text: string): string[][] => {
  const source = text.codePointAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  const firstLine = source.slice(
    0,
    source.includes("\n") ? source.indexOf("\n") : undefined
  );
  const delimiter = delimiterOf(firstLine);
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      quoted = true;
    } else if (char === delimiter) {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") {
        index += 1;
      }
      record.push(field);
      field = "";
      if (record.length > 1 || record[0] !== "") {
        records.push(record);
      }
      record = [];
    } else {
      field += char;
    }
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
};

/** A CSV text as objects keyed by its header. */
export const csvRows = (
  text: string
): { readonly columns: string[]; readonly rows: Record<string, string>[] } => {
  const [header = [], ...body] = parseCsv(text);
  const columns = header.map((name) => name.trim());
  return {
    columns,
    rows: body.map((fields) =>
      Object.fromEntries(
        columns.map((name, index) => [name, fields[index] ?? ""])
      )
    ),
  };
};
