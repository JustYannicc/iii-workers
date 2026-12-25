// What is left of what people store in Grafana once it is read: of a plugin's query only the fields
// that are known, and elsewhere nothing whose name says it is a secret, however it is kept.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { asRead, withoutKeys } from "../src/blanking.ts";
import { errorSaid, holdsMark, textWithout } from "../src/secret-names.ts";

const B = "[blank]";
const cleanOf = (answer: Parameters<typeof withoutKeys>[0]) =>
  withoutKeys(answer).clean;
/** Nothing that begins as every secret of these tests does. */
const isGone = (value: Schema.Json) => {
  assert.doesNotMatch(JSON.stringify(value), /VVV/u);
};

const STRANGE = {
  auth_method: "VVV1",
  datasource: { type: "somebody-strange-datasource", uid: "s1" },
  favouriteColour: "VVV2",
  format: "table",
  hide: false,
  nested: { deeper: [{ value: "VVV3" }], isOn: true },
  pin: 12_345,
  query: "select 1",
  refId: "A",
  url: "https://example.com/VVV4/in/the/path",
};
const STRANGE_READ = {
  ...STRANGE,
  auth_method: B,
  favouriteColour: B,
  nested: { deeper: [{ value: B }], isOn: true },
  pin: B,
  url: B,
};

test("a query of a plugin nobody knows keeps its text and the fields that are known, wherever it stands", () => {
  const places = {
    annotations: {
      list: [
        {
          datasource: STRANGE.datasource,
          enable: true,
          iconColor: "red",
          name: "Deploys",
          somethingElse: "VVV5",
          target: STRANGE,
        },
      ],
    },
    correlation: { config: { target: STRANGE } },
    history: { queries: [STRANGE] },
    panels: [{ datasource: STRANGE.datasource, targets: [STRANGE] }],
    rule: { data: [{ datasourceUid: "s1", model: STRANGE, refId: "A" }] },
    spec: { expressions: { A: { datasourceUID: "s1", model: STRANGE } } },
    variable: { datasource: STRANGE.datasource, name: "job", query: STRANGE },
  };
  const read = cleanOf(places);
  isGone(read);
  assert.deepEqual(read.panels, [
    { datasource: STRANGE.datasource, targets: [STRANGE_READ] },
  ]);
  assert.deepEqual(read.history, { queries: [STRANGE_READ] });
  assert.deepEqual(read.rule, {
    data: [{ datasourceUid: "s1", model: STRANGE_READ, refId: "A" }],
  });
  assert.deepEqual(read.annotations, {
    list: [
      {
        datasource: STRANGE.datasource,
        enable: true,
        iconColor: "red",
        name: "Deploys",
        somethingElse: B,
        target: STRANGE_READ,
      },
    ],
  });
});

test("a query says for itself what kind it is of, not its panel, and one that does not is of none", () => {
  const prometheus = { type: "prometheus", uid: "p" };
  const read = cleanOf({
    datasource: prometheus,
    targets: [
      { expr: "up", refId: "A", scenario: "kept" },
      { datasource: "My plugin", refId: "B", scenario: "VVV" },
      { datasource: { uid: "x" }, refId: "C", scenario: "VVV" },
      { ...STRANGE, refId: "D" },
    ],
  });
  isGone(read);
  assert.match(JSON.stringify(read), /"scenario":"kept"/u);
});

const QUERIES = [
  '{app="shop"} |~ "(?i)level=error"',
  '{app="nginx"} |= "/search?q=shoes"',
  '{app="nginx"} |~ "/search\\\\?q=.*" | regexp ".*?code=(?P<c>\\\\d+)"',
  "select * from visits where url like '%?utm_source=google%'",
  "select * from users where token = 'a' and page = '/x?token=b'",
  'sum(rate(http_requests_total{code=~"5.."}[5m]))',
];

test("a query's own text comes back exactly as it is stored, wherever a read shows it", () => {
  for (const query of QUERIES) {
    for (const datasource of [
      { type: "loki", uid: "l" },
      STRANGE.datasource,
      null,
    ]) {
      const stored = {
        list: [{ datasource, definition: query, name: "job", query }],
        rules: [{ name: "Slow", query, type: "alerting" }],
        targets: [
          { datasource, expr: query, refId: "A" },
          { datasource, rawSql: query, refId: "B" },
          { datasource, query, refId: "C" },
        ],
      };
      assert.deepEqual(withoutKeys(stored), { blanked: [], clean: stored });
    }
  }
});

test("a query text of a variable stays too, and an address in a field called so outside a query does not", () => {
  const [query = ""] = QUERIES;
  const loki = { type: "loki", uid: "l" };
  const stored = {
    list: [{ datasource: loki, name: "job", query: { stream: query } }],
    spec: {
      name: "job",
      query: { kind: "loki", spec: { __legacyStringValue: query } },
    },
  };
  assert.deepEqual(withoutKeys(stored), { blanked: [], clean: stored });
  const address = "https://ada:VVV@example.com/x?token=VVV";
  for (const name of ["definition", "expression", "query", "target"]) {
    isGone(cleanOf({ jsonData: { [name]: address } }));
    isGone(cleanOf({ panels: [{ options: { [name]: address } }] }));
  }
});

test("a data source a person called grafana is not Grafana's own", () => {
  const target = { refId: "A", scenario: "VVV" };
  isGone(cleanOf({ targets: [{ ...target, datasource: "grafana" }] }));
  const own = {
    targets: [{ datasource: "-- Grafana --", refId: "A", tags: ["deploy"] }],
  };
  assert.deepEqual(cleanOf(own), own);
});

test("a plugin's query written as JSON in a variable or a panel is read as that query", () => {
  const text = JSON.stringify({ favourite: "VVV", query: "select 1" });
  const read = JSON.stringify({ favourite: B, query: "select 1" });
  const { datasource } = STRANGE;
  assert.deepEqual(
    cleanOf({
      list: [{ datasource, definition: text, name: "job", query: text }],
      spec: { definition: text, name: "job" },
      targets: [{ datasource, query: text, refId: "A" }],
    }),
    {
      list: [{ datasource, definition: read, name: "job", query: read }],
      spec: { definition: read, name: "job" },
      targets: [{ datasource, query: read, refId: "A" }],
    }
  );
  const known = { type: "loki", uid: "l" };
  const kept = { targets: [{ datasource: known, expr: text, refId: "A" }] };
  assert.deepEqual(cleanOf(kept), kept);
});

test("Grafana's own expressions and annotations are known by their uid too", () => {
  const conditions = [{ evaluator: { params: [5], type: "gt" } }];
  const stored = {
    annotations: {
      list: [
        {
          datasource: { type: "datasource", uid: "grafana" },
          enable: true,
          iconColor: "red",
          name: "Deploys",
          target: { limit: 100, matchAny: false, tags: ["deploy"] },
        },
      ],
    },
    data: [
      { datasourceUid: "-100", model: { conditions, refId: "A" }, refId: "A" },
      { model: { conditions, datasource: { uid: "-100" }, refId: "B" } },
      { model: { conditions, datasource: { uid: "__expr__" }, refId: "C" } },
    ],
  };
  assert.deepEqual(withoutKeys(stored), { blanked: [], clean: stored });
});

test("a label called error is a label, and what Grafana writes under Error is said again", () => {
  const read = cleanOf({
    alerts: [
      {
        annotations: { Error: "request with VVV failed", summary: "Slow" },
        labels: { error: "E42", token: "VVV" },
      },
    ],
  });
  isGone(read);
  assert.match(JSON.stringify(read), /"error":"E42"/u);
  assert.match(JSON.stringify(read), /"summary":"Slow"/u);
});

test("a text too deep to be looked through is left out, and a name of any length is read at once", () => {
  const started = performance.now();
  const deep = "[".repeat(5000) + "]".repeat(5000);
  assert.deepEqual(cleanOf({ text: deep }), { text: B });
  const name = `${"1".repeat(100_000)}a`;
  const pairs = [[name, "x"]];
  assert.deepEqual(cleanOf({ pairs }), { pairs });
  assert.ok(performance.now() - started < 2000);
});

test("a newer dashboard's queries, annotations and variables are read the same way", () => {
  const read = cleanOf({
    spec: {
      annotations: [
        {
          kind: "AnnotationQuery",
          spec: {
            enable: true,
            iconColor: "red",
            name: "Deploys",
            options: { anything: "VVV" },
            query: { kind: "strange", spec: { anything: "VVV" } },
          },
        },
      ],
      elements: {
        one: {
          kind: "Panel",
          spec: {
            data: {
              kind: "QueryGroup",
              spec: {
                queries: [
                  {
                    kind: "PanelQuery",
                    spec: {
                      hidden: false,
                      query: {
                        kind: "strange",
                        spec: { anything: "VVV", query: "select 1" },
                      },
                      refId: "A",
                    },
                  },
                  {
                    kind: "PanelQuery",
                    spec: {
                      hidden: false,
                      query: {
                        group: "prometheus",
                        kind: "DataQuery",
                        spec: { expr: "up", scenario: "kept" },
                      },
                      refId: "B",
                    },
                  },
                ],
              },
            },
          },
        },
      },
      variables: [
        {
          kind: "ConstantVariable",
          spec: {
            current: { text: "VVV", value: "VVV" },
            name: "apiToken",
            query: "VVV",
          },
        },
        {
          kind: "CustomVariable",
          spec: { current: { text: "eu" }, name: "region", query: "eu,us" },
        },
      ],
    },
  });
  isGone(read);
  for (const kept of ["select 1", "kept", "eu,us", "Deploys"]) {
    assert.ok(JSON.stringify(read).includes(kept), kept);
  }
});

test("a query written as JSON in a text is read as the query it is, and stays the text it was otherwise", () => {
  const text = JSON.stringify([
    { datasourceUid: "s1", model: STRANGE, refId: "A" },
  ]);
  const { blanked, clean } = withoutKeys({ rules: [{ query: text }] });
  isGone(clean);
  assert.deepEqual(clean, {
    rules: [
      {
        query: JSON.stringify([
          { datasourceUid: "s1", model: STRANGE_READ, refId: "A" },
        ]),
      },
    ],
  });
  assert.ok(blanked.includes("rules.0.query.0.model.favouriteColour"));
  const plain = '{ "a":  1 }';
  assert.deepEqual(cleanOf({ text: plain }), { text: plain });
});

test("an annotation of a plugin is one without its colour too", () => {
  isGone(
    cleanOf({
      annotations: {
        list: [{ enable: true, name: "Deploys", somethingElse: "VVV" }],
      },
    })
  );
});

test("headers and parameters have their values only where the name is known to be harmless", () => {
  const read = cleanOf({
    customQueryParameters: "limit=5&one=VVV",
    headers: [
      ["Accept", "text/csv"],
      ["X-Whatever", "VVV"],
      { key: "Content-Type", value: "text/csv" },
      { name: "X-Other", secure: true, value: "VVV" },
      "Authorization: VVV",
    ],
    httpHeaders: { Accept: "text/csv", "X-Whatever": ["VVV"] },
    params: { key: "VVV", limit: 5 },
    queryParams: "whatever=VVV",
    urlParameters: [["whatever", "VVV", "VVV"]],
  });
  isGone(read);
  assert.deepEqual(read, {
    customQueryParameters: `limit=5&one=${B}`,
    headers: [
      ["Accept", "text/csv"],
      ["X-Whatever", B],
      { key: "Content-Type", value: "text/csv" },
      { name: "X-Other", secure: true, value: B },
      B,
    ],
    httpHeaders: { Accept: "text/csv", "X-Whatever": [B] },
    params: { key: B, limit: 5 },
    queryParams: `whatever=${B}`,
    urlParameters: [[B, B, B]],
  });
});

test("an expression keeps its parameters, a panel's own plugin does not, whatever its data source is", () => {
  const datasource = { type: "prometheus", uid: "p" };
  const conditions = [
    { evaluator: { params: [5], type: "gt" }, query: { params: ["A"] } },
  ];
  const read = cleanOf({
    panels: [
      {
        datasource,
        options: { headerParameters: [{ name: "whatever", value: "VVV" }] },
        targets: [
          {
            conditions,
            datasource: { type: "__expr__", uid: "__expr__" },
            refId: "B",
          },
        ],
      },
    ],
  });
  isGone(read);
  assert.ok(JSON.stringify(read).includes(JSON.stringify(conditions)));
});

const SECRET_NAMES = [
  "Ocp-Apim-Subscription-Key",
  "DD-APPLICATION-KEY",
  "encryptionKey",
  "signingKey",
  "service_key",
  "routing_key",
  "integrationKey",
  "licenseKey",
  "API key",
  "X-Auth",
  "authHeader",
  "pass",
  "passcode",
  "jwt",
  "bearer",
  "Set-Cookie",
  "dsn",
  "signature",
  "sig",
  "password1",
  "passwords",
  "secrets",
  "apiKeys",
  "accessToken",
  "client_secret",
  "Authorization",
  "accessTokens",
  "apiTokens",
  "tokenValue",
  "secretValue",
  "passwordHash",
  "privateKeyPem",
  "privateKeyData",
  "credentialsJson",
  "serviceAccountJson",
  "dbpass",
  "userpass",
  "connStr",
  "apikey_v2",
  "hmacsignature",
  "sharedaccesssignature",
];

test("under a secret's name nothing is left but its form", () => {
  for (const name of SECRET_NAMES) {
    for (const value of [
      "VVV",
      ["VVV"],
      { value: "VVV", whatever: ["VVV"] },
      12_345,
    ]) {
      const read = cleanOf({ [name]: value });
      assert.doesNotMatch(JSON.stringify(read), /VVV|12345/u, name);
    }
  }
  assert.deepEqual(
    cleanOf({ pairs: [["api_key", "VVV"]], tags: ["secret", "shop"] }),
    { pairs: [["api_key", B]], tags: ["secret", "shop"] }
  );
  assert.deepEqual(cleanOf({ secureJsonFields: { password: true } }), {
    secureJsonFields: { password: true },
  });
});

test("a header kept as one text has its value only where its name is harmless", () => {
  assert.deepEqual(
    cleanOf({
      header: "Accept: text/csv",
      jsonData: { customHeader: "Authorization: Bearer VVV" },
      proxy: { header: "X_API_KEY: VVV" },
      table: { header: "Last seen" },
    }),
    {
      header: "Accept: text/csv",
      jsonData: { customHeader: `Authorization: ${B}` },
      proxy: { header: `X_API_KEY: ${B}` },
      table: { header: "Last seen" },
    }
  );
});

test("what is no secret stays", () => {
  const harmless = {
    accessKeyId: "AKIA",
    bypass: "never",
    completionTokens: "3",
    mappings: [
      { options: { pass: { color: "green", text: "Passed" } }, type: "value" },
    ],
    secretName: "shop-tls",
    tokenCount: "7",
    tokenType: "Bearer",
    tokenUrl: "https://example.com/oauth/token",
    filters: [{ key: "token", operator: "=", value: "checkout" }],
    groupKey: "job",
    groupNextToken: "page2",
    keyColumn: "id",
    maxTokens: 5,
    secretary: "Bo",
    signature: "valid",
    tokens: "7",
    total_tokens: 9,
    transformations: [
      { options: { renameByName: { password: "Changed", token: "Token" } } },
    ],
    url: "/d/abc/shop?orgId=1&from=now-1h&to=now&var-key=shop&viewPanel=4#top",
  };
  assert.deepEqual(withoutKeys(harmless), { blanked: [], clean: harmless });
});

test("an address loses its sign-in and every parameter not known to be harmless, whatever divides them", () => {
  assert.equal(
    textWithout(
      "Get https://ada:VVV@example.com/a?whatever=VVV&max=5;jwt=VVV#access_token=VVV now"
    ),
    `Get https://${B}@example.com/a?whatever=${B}&max=5;jwt=${B}#access_token=${B} now`
  );
  assert.equal(textWithout("/render?var-token=VVV"), `/render?var-token=${B}`);
  for (const query of [
    'sum(rate(http_requests_total{job="api", code=~"5.."}[5m]))',
    '{app="shop"} |= "a=b" | json | status >= 500',
    "select a from b where c = 1 and d <> 'e'",
  ]) {
    assert.equal(asRead(query), query);
  }
});

test("a query's error is said again from what is known of it", () => {
  assert.equal(
    errorSaid('bad_data: 1:6: parse error: unexpected "]"'),
    '1:6: parse error: unexpected "]"'
  );
  assert.equal(
    errorSaid('pq: column "naem" does not exist'),
    'column "naem" does not exist'
  );
  for (const error of [
    'Get "https://e.com/x?api_key=VVV": dial tcp: connection refused',
    "Post https://e.com/VVV: context deadline exceeded",
    "request with VVV failed",
    "syntax error at https://e.com/VVV",
  ]) {
    isGone(errorSaid(error));
  }
  isGone(cleanOf({ lastError: "request with VVV failed" }));
});

test("the mark is known in other letters and encoded, and other brackets are none", () => {
  for (const written of [
    "[blank]",
    "[BLANK]",
    "[ Blank ]",
    "%5Bblank%5D",
    "%255bBlank%255d",
    JSON.stringify({ text: JSON.stringify("\\u005bblank\\u005d") }),
  ]) {
    assert.ok(holdsMark(`x ${written} y`), written);
  }
  for (const written of ["blank", "[[:blank:]]", "[not blank]"]) {
    assert.ok(!holdsMark(written), written);
  }
});
