import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  TERMS_DESCRIPTION,
  TERMS_PROMPT_SNIPPET,
  TermsSchema,
  cleanArgs,
  createTermsTool,
  localDate,
  runTerms,
  toToolResult,
  validate,
  type TermsDependencies,
  type TermsParams,
} from "../lib/tool.ts";
import { TermsError, type WorkspaceAccess } from "../lib/workspace.ts";

const SPEC = readFileSync(new URL("../specs/terms-tool.md", import.meta.url), "utf8");
const ROOT = "/repo";

/** A workspace with fixed contents that records its calls and its writes. */
function fakeWorkspace(
  options: {
    terms?: string;
    documents?: Record<string, string>;
    externalOwners?: Record<string, string>;
    gitFails?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const writes: { root: string; text: string }[] = [];
  const io: WorkspaceAccess = {
    async root() {
      calls.push("root");
      if (options.gitFails === true) throw new TermsError("git failed: boom");
      return ROOT;
    },
    async documents() {
      calls.push("documents");
      return new Map(Object.entries(options.documents ?? {}));
    },
    async document(_root, path) {
      calls.push("document");
      return (options.documents ?? {})[path];
    },
    async externalOwner(_root, path) {
      calls.push(`externalOwner:${path}`);
      return (options.externalOwners ?? {})[path];
    },
    async readTerms() {
      calls.push("readTerms");
      return options.terms === undefined ? undefined : new TextEncoder().encode(options.terms);
    },
    async writeTerms(root, text) {
      writes.push({ root, text });
    },
    async realpath(path) {
      return path;
    },
  };
  return { io, calls, writes };
}

function depsOver(io: WorkspaceAccess, today = "2026-11-14"): TermsDependencies {
  return { cwd: ROOT, io, today: () => today };
}

const RENDERED = `  - id: rendered-view
    label: rendered view
    meaning: How a document looks once rendered.
    owner: docs/view.md
    group: Rendering
    key: confusable
    status: active
    reject:
      - html preview
    history:
      - { date: 2026-01-02, op: add }
`;

const TERMS_FILE = `  - id: terms-file
    label: terms file
    meaning: The workspace thesaurus file.
    owner: docs/view.md
    group: Files
    key: confusable
    status: active
    history:
      - { date: 2026-01-02, op: add }
`;

const RELATED = `  - id: rendered-view
    label: rendered view
    meaning: How a terms file view looks once rendered.
    owner: docs/view.md
    group: Rendering
    key: confusable
    status: active
    reject:
      - html preview
    distinguish:
      - terms-file
      - ghost-id
    history:
      - { date: 2026-01-02, op: add }
`;

const BASE = `terms:\n${RENDERED}`;
const RELATED_FILE = `terms:\n${RELATED}${TERMS_FILE}`;
const BOTH = `terms:\n${RENDERED}${TERMS_FILE}`;

/** A deprecated entry whose id sorts before the other entries. */
const DEPRECATED_VIEW = `  - id: old-view
    label: old view
    meaning: An old way to view.
    owner: docs/view.md
    group: Rendering
    key: confusable
    status: deprecated
    reason: out-of-scope
    history:
      - { date: 2026-01-02, op: add }
      - { date: 2026-02-02, op: deprecate, reason: out-of-scope }
`;

const WITH_DEPRECATED_VIEW = `terms:\n${DEPRECATED_VIEW}${RENDERED}${TERMS_FILE}`;

/** An entry owned by another document, in a group whose name needs normalising. */
const OTHER_VIEW = `  - id: other-view
    label: other view
    meaning: A view described elsewhere.
    owner: docs/other.md
    group: Rendering  Views
    key: shared
    status: active
    history:
      - { date: 2026-01-02, op: add }
`;

/** Entries that differ in status, key, group, and owner, in ascending id order. */
const FILTERABLE = `terms:\n${DEPRECATED_VIEW}${OTHER_VIEW}${RENDERED}${TERMS_FILE}`;

const VIEW = "# View\n\nThe rendered view shows the page.\n";
const OTHER = "Use the html preview here.\n";
const DOCUMENTS = { "docs/view.md": VIEW, "docs/other.md": OTHER };

const P001_TEXT = '"html preview" is rejected: use "rendered view" (rendered-view)';

test("1.3 texts: the description, the prompt snippet, and the field descriptions are the specified texts", () => {
  const tool = createTermsTool(fakeWorkspace().io);
  assert.equal(tool.name, "Terms");
  assert.equal(tool.label, "Terms");
  assert.equal(tool.executionMode, "sequential");
  assert.equal(tool.description, TERMS_DESCRIPTION);
  assert.equal(tool.promptSnippet, TERMS_PROMPT_SNIPPET);
  assert.ok(SPEC.includes(TERMS_DESCRIPTION), "description is the text of terms-tool.md");
  assert.ok(SPEC.includes(TERMS_PROMPT_SNIPPET), "snippet is the text of terms-tool.md");
});

test("1.1 schema: object, additionalProperties false, action required, fields as specified", () => {
  const schema = JSON.parse(JSON.stringify(TermsSchema)) as Record<string, unknown>;
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["action"]);
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(properties), [
    "action",
    "thesaurus",
    "include",
    "exclude",
    "query",
    "uses",
    "id",
    "label",
    "meaning",
    "owner",
    "group",
    "key",
    "status",
    "reject",
    "distinguish",
    "addReject",
    "removeReject",
    "addDistinguish",
    "removeDistinguish",
    "forms",
    "into",
    "reason",
    "replacedBy",
    "path",
    "changes",
    "paths",
  ]);
  assert.deepEqual(properties.action?.anyOf, [
    { const: "find", type: "string" },
    { const: "check", type: "string" },
    { const: "add", type: "string" },
    { const: "update", type: "string" },
    { const: "rename", type: "string" },
    { const: "merge", type: "string" },
    { const: "split", type: "string" },
    { const: "deprecate", type: "string" },
    { const: "reown", type: "string" },
    { const: "import", type: "string" },
  ]);
  for (const field of [
    "thesaurus",
    "include",
    "exclude",
    "query",
    "uses",
    "id",
    "meaning",
    "path",
    "reject",
    "addReject",
    "into",
    "replacedBy",
    "paths",
  ]) {
    const admitted = properties[field]?.anyOf;
    assert.ok(Array.isArray(admitted), `${field} is a union`);
    assert.ok(
      admitted.some(
        (member) =>
          typeof member === "object" &&
          member !== null &&
          "type" in member &&
          member.type === "null",
      ),
      `${field} admits null`,
    );
  }
});

test("1.1 schema: each property carries its specified description, verbatim from the spec", () => {
  const schema = JSON.parse(JSON.stringify(TermsSchema)) as Record<string, unknown>;
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  const expected: Record<string, string> = {
    action:
      "find: look entries up. check: report findings. add, update, rename, merge, split, deprecate, reown, import: change the terms file.",
    thesaurus:
      'Optional thesaurus name ("default" or slug); when omitted, find/check cover all thesauri and mutations infer from owner, path, or id.',
    include:
      "For add, update, or import: workspace-relative glob patterns selecting documents in this thesaurus's scope.",
    exclude:
      "For add, update, or import: workspace-relative glob patterns excluded from this thesaurus's scope.",
    query:
      "For find: text to look for in ids, labels, reject phrases, forms, and meanings, ignoring case; optional when a filter (status, key, group, owner) is given.",
    uses: "For find: when true, list each match's prose occurrences and code-span uses with line, column, and enclosing heading.",
    id: 'The entry\'s id, a lowercase slug such as "rendered-view"; for add, the new id; optional on update when include or exclude is set.',
    label: "For add and rename: the one preferred term, in base form, lowercase unless a name.",
    meaning: "For add (required) or update (optional): one sentence saying what the concept is.",
    owner:
      "For add and reown: the owner path of the Markdown file that defines the term, relative to the workspace root; leading ../ is allowed. For find: list only entries with this owner.",
    group:
      "For add: the group the entry is listed under. For find: list only entries in this group.",
    key: "For add (required) or update (optional): shared for use by two or more documents, confusable for one or more, local for use only by the owner. For find: list only entries with this key.",
    status:
      "For find: list only active or only deprecated entries. For update: active returns a deprecated entry to active; the other update fields apply as well.",
    addReject: "For update: specific reject phrases to add; already-present phrases are refused.",
    removeReject: "For update: reject phrases to remove; missing phrases are refused.",
    addDistinguish:
      "For update: existing ids to distinguish from, on both entries; self and existing relations are refused.",
    removeDistinguish:
      "For update: ids to stop distinguishing from, on both entries; missing relations are refused.",
    reject:
      "For add: specific phrases that must not be used for this concept; never ordinary words.",
    distinguish: "For add: ids of neighbouring concepts a reader could confuse with this one.",
    forms:
      "For add and rename: irregular inflections of the label only; regular plurals are derived.",
    into: "For merge: the one id that absorbs the entry. For split: the two or more ids that replace it; add them first.",
    reason: "For deprecate: renamed (with one replacedBy) or out-of-scope (with none).",
    replacedBy: "For deprecate: the id of the entry that replaces it.",
    path: "For import: the workspace-relative path of the Markdown thesaurus.",
    changes:
      "For check: the changed files, each { path, before, from }: before is the text before the change, null for a new file; from is the old path of a moved file.",
    paths:
      "For check: workspace paths of Markdown documents to prose-check alone; mutually exclusive with changes.",
  };
  for (const [field, description] of Object.entries(expected)) {
    assert.equal(properties[field]?.description, description, field);
    assert.ok(SPEC.includes(description), `${field} description is in terms-tool.md`);
  }
});

test("1.1 schema: status admits active or deprecated, and find accepts it", () => {
  const schema = JSON.parse(JSON.stringify(TermsSchema)) as Record<string, unknown>;
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  assert.deepEqual(properties.status?.anyOf, [
    { const: "active", type: "string" },
    { const: "deprecated", type: "string" },
    { type: "null" },
  ]);
  assert.equal(validate(cleanArgs({ action: "update", id: "a", status: "active" })), undefined);
  assert.equal(validate(cleanArgs({ action: "find", status: "active" })), undefined);
  assert.equal(validate(cleanArgs({ action: "find", status: "deprecated" })), undefined);
  assert.equal(
    validate(
      cleanArgs({
        action: "add",
        id: "a",
        label: "l",
        meaning: "m",
        owner: "o.md",
        group: "g",
        key: "shared",
        status: "active",
      }),
    ),
    "status is not valid for action add",
  );
});

test("1.2 validation: the first failing check gives its text", async () => {
  const cases: [TermsParams, string][] = [
    [{ action: "find", query: "x", id: "a" }, "id is not valid for action find"],
    [{ action: "find" }, "action find requires query or a filter"],
    [{ action: "find", query: null }, "action find requires query or a filter"],
    [{ action: "check", query: "x" }, "query is not valid for action check"],
    [
      { action: "add", id: "a", label: "l", meaning: "m", owner: "o.md", group: "g" },
      "action add requires key",
    ],
    [
      { action: "add", label: "l", meaning: "m", owner: "o.md", group: "g", key: "shared" },
      "action add requires id",
    ],
    [{ action: "find", query: "   " }, "query must be a non-empty string"],
    [{ action: "rename", id: " ", label: "l" }, "id must be a non-empty string"],
    [
      {
        action: "add",
        id: "a",
        label: "l",
        meaning: "m",
        owner: "o.md",
        group: "g",
        key: "shared",
        reject: ["ok", " "],
      },
      "reject must hold non-empty strings",
    ],
    [{ action: "merge", id: "a", into: [] }, "merge takes exactly one id in into"],
    [{ action: "merge", id: "a", into: ["b", "c"] }, "merge takes exactly one id in into"],
    [
      { action: "import", path: "docs/t.md", id: "x", label: "y" },
      "id is not valid for action import",
    ],
    [{ action: "deprecate", id: "a" }, "action deprecate requires reason"],
    ...(["addReject", "removeReject", "addDistinguish", "removeDistinguish"] as const).map(
      (field) =>
        [
          {
            action: "add",
            id: "a",
            label: "l",
            meaning: "m",
            owner: "o.md",
            group: "g",
            key: "shared",
            [field]: ["x"],
          },
          `${field} is not valid for action add`,
        ] as [TermsParams, string],
    ),
    // The table order decides: `id` is checked before `into`.
    [{ action: "merge", into: ["b"] }, "action merge requires id"],
    // Check 1 comes before check 3: a non-accepted empty field is reported as not valid.
    [{ action: "find", query: "x", id: "" }, "id is not valid for action find"],
  ];
  for (const [params, message] of cases) {
    const { io, calls } = fakeWorkspace({ terms: BASE });
    const outcome = await runTerms(params, depsOver(io));
    assert.deepEqual(outcome, { isError: true, text: message }, JSON.stringify(params));
    assert.deepEqual(calls, [], "no file is read before validation");
  }
});

test("1.2 validation: a null field counts as absent and strings are trimmed", async () => {
  // `id` and `reject` are null, so they are absent and the find is accepted; the query is trimmed.
  const found = await runTerms(
    { action: "find", query: "  rendered   view ", id: null, reject: null },
    depsOver(fakeWorkspace({ terms: BASE }).io),
  );
  assert.ok(!found.isError && found.details.action === "find");
  assert.deepEqual(found.details.ids, ["rendered-view"]);
  assert.ok(found.text.startsWith('1 entries match "rendered view":'), found.text);

  // The one id of `into` is trimmed before it is used.
  const merged = await runTerms(
    { action: "merge", id: "terms-file", into: [" rendered-view "] },
    depsOver(fakeWorkspace({ terms: BOTH, documents: DOCUMENTS }).io),
  );
  assert.equal(merged.isError, false, merged.text);
  assert.ok(merged.text.startsWith("Merged terms-file into rendered-view"), merged.text);
});

test("1.2 validation: a rejected call reads no file and writes none", async () => {
  const { io, calls, writes } = fakeWorkspace({ terms: BASE });
  const outcome = await runTerms({ action: "find" }, depsOver(io));
  assert.equal(outcome.isError, true);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("3.1 find: the matching entries, related entries, and the text of a call", async () => {
  const { io } = fakeWorkspace({ terms: RELATED_FILE, documents: DOCUMENTS });
  const outcome = await runTerms({ action: "find", query: "  terms   file " }, depsOver(io));
  assert.deepEqual(outcome, {
    isError: false,
    text: [
      '2 entries match "terms file":',
      'terms-file "terms file" · active · confusable · Files · owner docs/view.md',
      "  meaning: The workspace thesaurus file.",
      '  distinguish: rendered-view "rendered view"',
      'rendered-view "rendered view" · active · confusable · Rendering · owner docs/view.md',
      "  meaning: How a terms file view looks once rendered.",
      '  reject: "html preview"',
      '  distinguish: ghost-id (not an entry), terms-file "terms file"',
    ].join("\n"),
    details: { action: "find", ids: ["terms-file", "rendered-view"] },
  });
});

test("3.1 find: a match by reject phrase, ignoring case", async () => {
  const { io } = fakeWorkspace({ terms: BASE });
  const outcome = await runTerms({ action: "find", query: "PREVIEW" }, depsOver(io));
  assert.deepEqual(outcome, {
    isError: false,
    text: [
      '1 entries match "PREVIEW":',
      'rendered-view "rendered view" · active · confusable · Rendering · owner docs/view.md',
      "  meaning: How a document looks once rendered.",
      '  reject: "html preview"',
    ].join("\n"),
    details: { action: "find", ids: ["rendered-view"] },
  });
});

test("3.1 find: no match, and the T001 line after it", async () => {
  const { io } = fakeWorkspace({ terms: BASE });
  assert.deepEqual(await runTerms({ action: "find", query: "zebra" }, depsOver(io)), {
    isError: false,
    text: 'No entry matches "zebra"',
    details: { action: "find", ids: [] },
  });

  const broken = `${BASE}  - id: zz-broken
    label: broken term
    owner: docs/view.md
    group: Rendering
    key: confusable
    status: active
    history:
      - { date: 2026-01-02, op: add }
`;
  const withT001 = await runTerms(
    { action: "find", query: "zebra" },
    depsOver(fakeWorkspace({ terms: broken }).io),
  );
  assert.deepEqual(withT001, {
    isError: false,
    text: 'No entry matches "zebra"\n.pi/pi-dent/terms.yaml has 1 T001 findings; run check',
    details: { action: "find", ids: [] },
  });

  const matchWithT001 = await runTerms(
    { action: "find", query: "rendered" },
    depsOver(fakeWorkspace({ terms: broken }).io),
  );
  assert.deepEqual(matchWithT001, {
    isError: false,
    text: [
      '1 entries match "rendered":',
      'rendered-view "rendered view" · active · confusable · Rendering · owner docs/view.md',
      "  meaning: How a document looks once rendered.",
      '  reject: "html preview"',
      ".pi/pi-dent/terms.yaml has 1 T001 findings; run check",
    ].join("\n"),
    details: { action: "find", ids: ["rendered-view"] },
  });
});

test("3.1 find: a call lists no document", async () => {
  const { io, calls } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  await runTerms({ action: "find", query: "preview" }, depsOver(io));
  assert.deepEqual(calls, ["root", "readTerms"]);
});

test("3.1 find: a status filter alone lists the entries it admits", async () => {
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(await runTerms({ action: "find", status: "deprecated" }, depsOver(io)), {
    isError: false,
    text: [
      "1 entries match status deprecated:",
      'old-view "old view" · deprecated · confusable · Rendering · owner docs/view.md',
      "  meaning: An old way to view.",
      "  reason: out-of-scope",
    ].join("\n"),
    details: { action: "find", ids: ["old-view"] },
  });

  // Without a query the entries come in plain ascending id order.
  assert.deepEqual(await runTerms({ action: "find", status: "active" }, depsOver(io)), {
    isError: false,
    text: [
      "3 entries match status active:",
      'other-view "other view" · active · shared · Rendering  Views · owner docs/other.md',
      "  meaning: A view described elsewhere.",
      'rendered-view "rendered view" · active · confusable · Rendering · owner docs/view.md',
      "  meaning: How a document looks once rendered.",
      '  reject: "html preview"',
      'terms-file "terms file" · active · confusable · Files · owner docs/view.md',
      "  meaning: The workspace thesaurus file.",
    ].join("\n"),
    details: { action: "find", ids: ["other-view", "rendered-view", "terms-file"] },
  });
});

test("3.1 find: a query and a filter hold together, label-equal first", async () => {
  // Both entries share the key; the label-equal one comes first though its id sorts later.
  const related = fakeWorkspace({ terms: RELATED_FILE });
  assert.deepEqual(
    await runTerms(
      { action: "find", query: "terms file", key: "confusable" },
      depsOver(related.io),
    ),
    {
      isError: false,
      text: [
        '2 entries match "terms file", key confusable:',
        'terms-file "terms file" · active · confusable · Files · owner docs/view.md',
        "  meaning: The workspace thesaurus file.",
        '  distinguish: rendered-view "rendered view"',
        'rendered-view "rendered view" · active · confusable · Rendering · owner docs/view.md',
        "  meaning: How a terms file view looks once rendered.",
        '  reject: "html preview"',
        '  distinguish: ghost-id (not an entry), terms-file "terms file"',
      ].join("\n"),
      details: { action: "find", ids: ["terms-file", "rendered-view"] },
    },
  );

  // A query that only the deprecated entry carries leaves one match.
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  const deprecated = await runTerms(
    { action: "find", query: "view", status: "deprecated" },
    depsOver(io),
  );
  assert.deepEqual(deprecated, {
    isError: false,
    text: [
      '1 entries match "view", status deprecated:',
      'old-view "old view" · deprecated · confusable · Rendering · owner docs/view.md',
      "  meaning: An old way to view.",
      "  reason: out-of-scope",
    ].join("\n"),
    details: { action: "find", ids: ["old-view"] },
  });
});

test("3.1 find: a key filter alone lists the entries it admits", async () => {
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(await runTerms({ action: "find", key: "shared" }, depsOver(io)), {
    isError: false,
    text: [
      "1 entries match key shared:",
      'other-view "other view" · active · shared · Rendering  Views · owner docs/other.md',
      "  meaning: A view described elsewhere.",
    ].join("\n"),
    details: { action: "find", ids: ["other-view"] },
  });
});

test("3.1 find: a group filter compares the group normalised", async () => {
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(
    await runTerms({ action: "find", group: "  Rendering   Views " }, depsOver(io)),
    {
      isError: false,
      text: [
        '1 entries match group "Rendering Views":',
        'other-view "other view" · active · shared · Rendering  Views · owner docs/other.md',
        "  meaning: A view described elsewhere.",
      ].join("\n"),
      details: { action: "find", ids: ["other-view"] },
    },
  );

  const rendering = await runTerms({ action: "find", group: "Rendering" }, depsOver(io));
  assert.ok(!rendering.isError);
  assert.deepEqual(rendering.details, { action: "find", ids: ["old-view", "rendered-view"] });
  assert.ok(rendering.text.startsWith('2 entries match group "Rendering":'), rendering.text);
});

test("3.1 find: an owner filter alone lists the entries it admits", async () => {
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(await runTerms({ action: "find", owner: " docs/other.md " }, depsOver(io)), {
    isError: false,
    text: [
      "1 entries match owner docs/other.md:",
      'other-view "other view" · active · shared · Rendering  Views · owner docs/other.md',
      "  meaning: A view described elsewhere.",
    ].join("\n"),
    details: { action: "find", ids: ["other-view"] },
  });
});

test("3.1 find: no match with a filter, and the search text of every present part", async () => {
  const { io } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(
    await runTerms({ action: "find", query: "x", status: "deprecated" }, depsOver(io)),
    {
      isError: false,
      text: 'No entry matches "x", status deprecated',
      details: { action: "find", ids: [] },
    },
  );
  assert.deepEqual(
    await runTerms({ action: "find", query: "x", status: "active", key: "shared" }, depsOver(io)),
    {
      isError: false,
      text: 'No entry matches "x", status active, key shared',
      details: { action: "find", ids: [] },
    },
  );
  assert.deepEqual(
    await runTerms(
      {
        action: "find",
        query: "x",
        status: "active",
        key: "shared",
        group: "  Rendering   Views ",
        owner: "docs/other.md",
      },
      depsOver(io),
    ),
    {
      isError: false,
      text: 'No entry matches "x", status active, key shared, group "Rendering Views", owner docs/other.md',
      details: { action: "find", ids: [] },
    },
  );
  assert.deepEqual(await runTerms({ action: "find", group: "Ghost" }, depsOver(io)), {
    isError: false,
    text: 'No entry matches group "Ghost"',
    details: { action: "find", ids: [] },
  });
});

test("1.2 validation: find requires a query or a filter", async () => {
  const cases: [TermsParams, string][] = [
    [{ action: "find" }, "action find requires query or a filter"],
    [{ action: "find", query: null }, "action find requires query or a filter"],
    [
      { action: "find", query: null, status: null, key: null, group: null, owner: null },
      "action find requires query or a filter",
    ],
    // Check 1 comes first.
    [{ action: "find", id: "a" }, "id is not valid for action find"],
  ];
  for (const [params, message] of cases) {
    const { io, calls } = fakeWorkspace({ terms: FILTERABLE });
    assert.deepEqual(await runTerms(params, depsOver(io)), { isError: true, text: message });
    assert.deepEqual(calls, [], "no file is read before validation");
  }
  // Each filter alone satisfies check 6.
  for (const params of [
    { action: "find", status: "active" },
    { action: "find", key: "shared" },
    { action: "find", group: "Rendering" },
    { action: "find", owner: "docs/view.md" },
  ] as const) {
    assert.equal(validate(cleanArgs(params)), undefined, JSON.stringify(params));
  }
  // Check 3 comes before check 6: an empty query with a filter is not empty.
  assert.equal(
    validate(cleanArgs({ action: "find", query: "  ", status: "active" })),
    "query must be a non-empty string",
  );
});

test("1.2 validation: update takes status active only; use deprecate", async () => {
  const { io, calls } = fakeWorkspace({ terms: FILTERABLE });
  assert.deepEqual(
    await runTerms({ action: "update", id: "old-view", status: "deprecated" }, depsOver(io)),
    { isError: true, text: "update takes status active only; use deprecate" },
  );
  assert.deepEqual(calls, [], "no file is read before validation");
  assert.equal(validate(cleanArgs({ action: "update", id: "a", status: "active" })), undefined);
  // Check 1 comes before check 7.
  assert.equal(
    validate(cleanArgs({ action: "update", id: "a", status: "deprecated", query: "x" })),
    "query is not valid for action update",
  );
});

test("3.2 check: the header, then the findings in order, with the details", async () => {
  const { io } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  assert.deepEqual(await runTerms({ action: "check" }, depsOver(io)), {
    isError: false,
    text: ["1 findings · 2 documents · 1 entries", `docs/other.md:1:9 P001 ${P001_TEXT}`].join(
      "\n",
    ),
    details: {
      action: "check",
      findings: [
        {
          path: "docs/other.md",
          line: 1,
          column: 9,
          code: "P001",
          message: P001_TEXT,
        },
      ],
    },
  });
});

test("3.2 check: the header counts the documents and the items of terms, 0 when terms is not a sequence, broken items included", async () => {
  const { io } = fakeWorkspace({
    terms: "terms: x\n",
    documents: { "docs/a.md": "text\n", "docs/b.md": "text\n" },
  });
  const result = await runTerms({ action: "check" }, depsOver(io));
  assert.equal(result.text.split("\n")[0], "1 findings · 2 documents · 0 entries");

  const mixed = fakeWorkspace({
    terms: `terms:\n  - id: alpha\n    label: alpha\n    meaning: A thing.\n    owner: docs/a.md\n    group: Terms\n    key: confusable\n    status: active\n    history:\n      - { date: 2024-01-01, op: add }\n  - label: x\n`,
    documents: { "docs/a.md": "alpha\n", "docs/b.md": "text\n" },
  });
  const counted = await runTerms({ action: "check" }, depsOver(mixed.io));
  assert.equal(counted.text.split("\n")[0], "7 findings · 2 documents · 2 entries");
});

test("3.2 check: no terms file is a tool error", async () => {
  const { io } = fakeWorkspace({ documents: DOCUMENTS });
  assert.deepEqual(await runTerms({ action: "check" }, depsOver(io)), {
    isError: true,
    text: "no terms file at .pi/pi-dent/terms.yaml",
  });
});

test("2 workspace: a git failure is the tool error, and a failed read is a tool error", async () => {
  const gitFails = fakeWorkspace({ terms: BASE, gitFails: true });
  assert.deepEqual(await runTerms({ action: "check" }, depsOver(gitFails.io)), {
    isError: true,
    text: "git failed: boom",
  });
  const unreadable: WorkspaceAccess = {
    ...fakeWorkspace().io,
    async readTerms() {
      throw new TermsError("cannot read .pi/pi-dent/terms.yaml: EISDIR");
    },
  };
  assert.deepEqual(await runTerms({ action: "find", query: "x" }, depsOver(unreadable)), {
    isError: true,
    text: "cannot read .pi/pi-dent/terms.yaml: EISDIR",
  });
});

test("3.3 add: the summary, the write, and an empty edit list", async () => {
  const { io, writes } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  const outcome = await runTerms(
    {
      action: "add",
      id: "terms-file",
      label: "terms  file",
      meaning: "The workspace thesaurus file.",
      owner: "docs/view.md",
      group: "Files",
      key: "confusable",
    },
    depsOver(io, "2026-11-14"),
  );
  assert.deepEqual(outcome, {
    isError: false,
    text: [
      'Added terms-file "terms file" · .pi/pi-dent/terms.yaml written',
      "No occurrences to edit.",
    ].join("\n"),
    details: { action: "add", edits: [] },
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.root, ROOT);
  assert.ok(writes[0]?.text.includes("  - id: terms-file"));
  assert.ok(writes[0]?.text.includes("      - date: 2026-11-14\n        op: add\n"));
});

test("3.3 add: an existing id is a refusal, a tool error with nothing written", async () => {
  const { io, writes } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  const outcome = await runTerms(
    {
      action: "add",
      id: "rendered-view",
      label: "other",
      meaning: "m",
      owner: "docs/view.md",
      group: "g",
      key: "confusable",
    },
    depsOver(io),
  );
  assert.deepEqual(outcome, { isError: true, text: "rendered-view is already an entry" });
  assert.deepEqual(writes, []);
});

test("2 workspace: checks read external owner text and report T006 against it", async () => {
  const terms = BASE.replace("owner: docs/view.md", 'owner: "../other/owner.md"');
  const { io } = fakeWorkspace({
    terms,
    documents: DOCUMENTS,
    externalOwners: { "../other/owner.md": "No relevant term.\n" },
  });
  const result = await runTerms({ action: "check" }, depsOver(io));
  if (result.isError) assert.fail(result.text);
  assert.match(
    result.text,
    /T006 rendered-view: owner \.\.\/other\/owner\.md does not use "rendered view"/,
  );
});

test("3.3 reown accepts an external owner", async () => {
  const { io } = fakeWorkspace({
    terms: BASE.replace("owner: docs/view.md", "owner: ../old/owner.md"),
    documents: DOCUMENTS,
  });
  const result = await runTerms(
    { action: "reown", id: "rendered-view", owner: "../new/owner.md" },
    depsOver(io),
  );
  assert.equal(result.isError, false, result.text);
});

test("3.3 import accepts an Owner cell outside the workspace", async () => {
  const { io } = fakeWorkspace({
    documents: {
      "thesaurus.md":
        "# Tools\n\n| Term | Meaning | Owner | Avoid or distinguish |\n| --- | --- | --- | --- |\n| Remote | A remote concept. | ../remote/owner.md | |\n",
    },
  });
  const result = await runTerms({ action: "import", path: "thesaurus.md" }, depsOver(io));
  assert.equal(result.isError, false, result.text);
});

test("3.3 update: records a key and reject change and returns matching occurrences", async () => {
  const { io, writes } = fakeWorkspace({
    terms: BASE,
    documents: { "docs/view.md": "The rendered view.\n", "docs/other.md": "legacy preview.\n" },
  });
  const outcome = await runTerms(
    { action: "update", id: "rendered-view", key: "local", addReject: ["legacy preview"] },
    depsOver(io),
  );
  assert.deepEqual(outcome, {
    isError: false,
    text: [
      "Updated rendered-view · .pi/pi-dent/terms.yaml written",
      "1 occurrences to edit with your edit tool; no document was changed:",
      'docs/other.md:1:1 "legacy preview" → "rendered view"',
    ].join("\n"),
    details: {
      action: "update",
      edits: [
        { path: "docs/other.md", line: 1, column: 1, old: "legacy preview", new: "rendered view" },
      ],
    },
  });
  assert.equal(writes.length, 1);
  assert.ok(writes[0]?.text.includes("key: local"));
  assert.ok(writes[0]?.text.includes("op: update"));
});

test("3.3 update: changes the meaning and records the old one in history", async () => {
  const { io, writes } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  const outcome = await runTerms(
    { action: "update", id: "rendered-view", meaning: "The page as a reader sees it." },
    depsOver(io),
  );
  assert.equal(outcome.isError, false, outcome.text);
  assert.equal(writes.length, 1);
  assert.ok(writes[0]?.text.includes("    meaning: The page as a reader sees it.\n"));
  assert.ok(
    writes[0]?.text.includes(
      "      - date: 2026-11-14\n        op: update\n        meaning: How a document looks once rendered.\n",
    ),
  );
});

test("3.3 update: an unchanged meaning alone is refused", async () => {
  const { io, writes } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms(
      { action: "update", id: "rendered-view", meaning: "How a document looks once rendered." },
      depsOver(io),
    ),
    { isError: true, text: "update makes no changes to rendered-view" },
  );
  assert.equal(writes.length, 0);
});

test("3.3 update: status active returns a deprecated entry to active", async () => {
  const { io, writes } = fakeWorkspace({ terms: WITH_DEPRECATED_VIEW, documents: DOCUMENTS });
  const outcome = await runTerms(
    { action: "update", id: "old-view", status: "active" },
    depsOver(io),
  );
  assert.deepEqual(outcome, {
    isError: false,
    text: "Updated old-view · .pi/pi-dent/terms.yaml written\nNo occurrences to edit.",
    details: { action: "update", edits: [] },
  });
  assert.equal(writes.length, 1);
  assert.ok(
    writes[0]?.text.includes(
      "  - id: old-view\n    label: old view\n    meaning: An old way to view.\n    owner: docs/view.md\n    group: Rendering\n    key: confusable\n    status: active\n    history:",
    ),
  );
  assert.ok(
    writes[0]?.text.includes(
      "      - date: 2026-11-14\n        op: update\n        status: deprecated\n",
    ),
  );
});

test("3.3 rename: the edit list holds the old label as a reject occurrence", async () => {
  const { io, writes } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms({ action: "rename", id: "rendered-view", label: "rendered page" }, depsOver(io)),
    {
      isError: false,
      text: [
        'Renamed rendered-view "rendered view" → "rendered page" · .pi/pi-dent/terms.yaml written',
        "1 occurrences to edit with your edit tool; no document was changed:",
        'docs/view.md:3:5 "rendered view" → "rendered page"',
      ].join("\n"),
      details: {
        action: "rename",
        edits: [
          {
            path: "docs/view.md",
            line: 3,
            column: 5,
            old: "rendered view",
            new: "rendered page",
          },
        ],
      },
    },
  );
  assert.equal(writes.length, 1);
});

test("3.3 merge: moved reject phrases and the deprecated label, each with the suggested label", async () => {
  const { io, writes } = fakeWorkspace({ terms: BOTH, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms({ action: "merge", id: "rendered-view", into: ["terms-file"] }, depsOver(io)),
    {
      isError: false,
      text: [
        "Merged rendered-view into terms-file · .pi/pi-dent/terms.yaml written",
        "2 occurrences to edit with your edit tool; no document was changed:",
        'docs/other.md:1:9 "html preview" → "terms file"',
        'docs/view.md:3:5 "rendered view" → "terms file"',
      ].join("\n"),
      details: {
        action: "merge",
        edits: [
          { path: "docs/other.md", line: 1, column: 9, old: "html preview", new: "terms file" },
          { path: "docs/view.md", line: 3, column: 5, old: "rendered view", new: "terms file" },
        ],
      },
    },
  );
  assert.equal(writes.length, 1);
});

test("3.3 deprecate: the arrow with its replacements; no suggestion without one", async () => {
  const replaced = fakeWorkspace({ terms: BOTH, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms(
      { action: "deprecate", id: "rendered-view", reason: "renamed", replacedBy: ["terms-file"] },
      depsOver(replaced.io),
    ),
    {
      isError: false,
      text: [
        "Deprecated rendered-view (renamed) → terms-file · .pi/pi-dent/terms.yaml written",
        "2 occurrences to edit with your edit tool; no document was changed:",
        'docs/other.md:1:9 "html preview" → "terms file"',
        'docs/view.md:3:5 "rendered view" → "terms file"',
      ].join("\n"),
      details: {
        action: "deprecate",
        edits: [
          { path: "docs/other.md", line: 1, column: 9, old: "html preview", new: "terms file" },
          { path: "docs/view.md", line: 3, column: 5, old: "rendered view", new: "terms file" },
        ],
      },
    },
  );

  const alone = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms(
      { action: "deprecate", id: "rendered-view", reason: "out-of-scope" },
      depsOver(alone.io),
    ),
    {
      isError: false,
      text: [
        "Deprecated rendered-view (out-of-scope) · .pi/pi-dent/terms.yaml written",
        "1 occurrences to edit with your edit tool; no document was changed:",
        'docs/view.md:3:5 "rendered view" → no suggestion, rewrite by hand',
      ].join("\n"),
      details: {
        action: "deprecate",
        edits: [{ path: "docs/view.md", line: 3, column: 5, old: "rendered view", new: null }],
      },
    },
  );
});

test("3.3 reown: the summary with both owners and an empty edit list", async () => {
  const { io } = fakeWorkspace({ terms: BASE, documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms({ action: "reown", id: "rendered-view", owner: "docs/other.md" }, depsOver(io)),
    {
      isError: false,
      text: [
        "Moved the owner of rendered-view from docs/view.md to docs/other.md · .pi/pi-dent/terms.yaml written",
        "No occurrences to edit.",
      ].join("\n"),
      details: { action: "reown", edits: [] },
    },
  );
});

test("3.3 import: the summary, the edit list, and the reject candidates", async () => {
  const glossary = [
    "# Glossary",
    "",
    "## Rendering",
    "",
    "| Term | Meaning | Owner | Avoid or distinguish |",
    "| --- | --- | --- | --- |",
    "| Rendered view | How a document looks once rendered. | [view](view.md) | html preview |",
    "",
  ].join("\n");
  const { io, writes } = fakeWorkspace({
    documents: { ...DOCUMENTS, "docs/glossary.md": glossary },
  });
  assert.deepEqual(await runTerms({ action: "import", path: "docs/glossary.md" }, depsOver(io)), {
    isError: false,
    text: [
      "Imported 1 entries from docs/glossary.md · .pi/pi-dent/terms.yaml written",
      "No occurrences to edit.",
      "1 reject candidates; use update with addReject for specific phrases and drop ordinary words:",
      'rendered-view: "html preview"',
    ].join("\n"),
    details: {
      action: "import",
      edits: [],
      candidates: [{ id: "rendered-view", text: "html preview" }],
      localIds: [],
    },
  });
  assert.equal(writes.length, 1);
});

test("3.3 import: reports sorted local ids in its result text and details", async () => {
  const glossary =
    "# Glossary\n\n| Term | Meaning | Owner | Avoid or distinguish |\n| --- | --- | --- | --- |\n| Zeta | A concept. | owner.md | |\n| Alpha | A concept. | owner.md | |\n";
  const documents = { "glossary.md": glossary, "owner.md": "`Zeta` and Alpha." };
  const { io, writes } = fakeWorkspace({ documents });
  const result = await runTerms({ action: "import", path: "glossary.md" }, depsOver(io));
  assert.deepEqual(result, {
    isError: false,
    text: "Imported 2 entries from glossary.md; key local: alpha, zeta · .pi/pi-dent/terms.yaml written\nNo occurrences to edit.",
    details: { action: "import", edits: [], candidates: [], localIds: ["alpha", "zeta"] },
  });
  const written = writes[0];
  assert.ok(written);
  assert.equal((written.text.match(/key: local/g) ?? []).length, 2);
  const checked = await runTerms(
    { action: "check" },
    depsOver(fakeWorkspace({ terms: written.text, documents }).io),
  );
  assert.equal(checked.text, "0 findings · 2 documents · 2 entries");
});

test("3.3 import: a document without a thesaurus table is a refusal", async () => {
  const { io, writes } = fakeWorkspace({ documents: DOCUMENTS });
  assert.deepEqual(await runTerms({ action: "import", path: "docs/other.md" }, depsOver(io)), {
    isError: true,
    text: "docs/other.md has no thesaurus table",
  });
  assert.deepEqual(writes, []);
});

test("2 workspace: an operation without a terms file writes it with a new entry", async () => {
  const { io, writes } = fakeWorkspace({ documents: DOCUMENTS });
  const outcome = await runTerms(
    {
      action: "add",
      id: "rendered-view",
      label: "rendered view",
      meaning: "How a document looks once rendered.",
      owner: "docs/view.md",
      group: "Rendering",
      key: "confusable",
    },
    depsOver(io),
  );
  assert.equal(outcome.isError, false);
  assert.equal(writes.length, 1);
});

test("2 workspace: a rename of an absent file is a refusal", async () => {
  const { io } = fakeWorkspace({ documents: DOCUMENTS });
  assert.deepEqual(
    await runTerms({ action: "rename", id: "rendered-view", label: "x" }, depsOver(io)),
    { isError: true, text: "no terms file at .pi/pi-dent/terms.yaml" },
  );
});

test("2 workspace: a write failure is the tool error", async () => {
  const fake = fakeWorkspace({ documents: DOCUMENTS });
  const failing: WorkspaceAccess = {
    ...fake.io,
    async writeTerms() {
      throw new TermsError("cannot write .pi/pi-dent/terms.yaml: EACCES");
    },
  };
  assert.deepEqual(
    await runTerms(
      {
        action: "add",
        id: "rendered-view",
        label: "rendered view",
        meaning: "m",
        owner: "docs/view.md",
        group: "g",
        key: "confusable",
      },
      depsOver(failing),
    ),
    { isError: true, text: "cannot write .pi/pi-dent/terms.yaml: EACCES" },
  );
});

test("3 results: a tool error has its text and no details; a result has its details", () => {
  assert.deepEqual(toToolResult({ isError: true, text: "x" }), {
    content: [{ type: "text", text: "x" }],
    details: undefined,
    isError: true,
  });
  assert.deepEqual(
    toToolResult({ isError: false, text: "y", details: { action: "find", ids: [] } }),
    { content: [{ type: "text", text: "y" }], details: { action: "find", ids: [] } },
  );
});

test("3.2 changes report introduced findings, an empty line and label/form occurrences", async () => {
  const before = "rendered view\n";
  const current = "rendered view\nhtml preview; rendered views and `rendered view`.\n";
  const fake = fakeWorkspace({ terms: BASE, documents: { "docs/view.md": current } });
  const result = await createTermsTool(fake.io).execute(
    "x",
    { action: "check", changes: [{ path: " docs/view.md ", before }] },
    undefined,
    undefined,
    { cwd: ROOT } as never,
  );
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.details, {
    action: "check",
    findings: [{ path: "docs/view.md", line: 2, column: 1, code: "P001", message: P001_TEXT }],
    occurrences: [
      { id: "rendered-view", path: "docs/view.md", line: 2, column: 15, text: "rendered views" },
    ],
  });
  assert.deepEqual(result.content, [
    {
      type: "text",
      text: `1 findings introduced · 1 changes · 1 documents · 1 entries\ndocs/view.md:2:1 P001 ${P001_TEXT}\n\n1 label occurrences in changed lines; confirm each means its entry:\nrendered-view "rendered view": How a document looks once rendered.\n  docs/view.md:2:15 "rendered views"`,
    },
  ]);
});

test("3.2 label occurrence text normalises source whitespace without removing source markup", async () => {
  const result = await runTerms(
    { action: "check", changes: [{ path: "docs/view.md", before: null }] },
    depsOver(fakeWorkspace({ terms: BASE, documents: { "docs/view.md": "rendered\t*view*" } }).io),
  );
  assert.ok(!result.isError && result.details.action === "check");
  assert.deepEqual(result.details.occurrences, [
    { id: "rendered-view", path: "docs/view.md", line: 1, column: 1, text: "rendered *view" },
  ]);
  assert.ok(result.text.endsWith('  docs/view.md:1:1 "rendered *view"'));
});

test("3.2 label occurrence blocks group entries by id and positions by path", async () => {
  const dependencies = depsOver(
    fakeWorkspace({
      terms: BOTH,
      documents: {
        "docs/view.md": "terms file rendered view",
        "a.md": "rendered view",
      },
    }).io,
  );
  const result = await runTerms(
    {
      action: "check",
      changes: [
        { path: "docs/view.md", before: null },
        { path: "a.md", before: null },
      ],
    },
    dependencies,
  );
  assert.ok(!result.isError && result.details.action === "check");
  assert.deepEqual(result.details.occurrences, [
    { id: "rendered-view", path: "a.md", line: 1, column: 1, text: "rendered view" },
    { id: "rendered-view", path: "docs/view.md", line: 1, column: 12, text: "rendered view" },
    { id: "terms-file", path: "docs/view.md", line: 1, column: 1, text: "terms file" },
  ]);
  assert.ok(
    result.text.endsWith(
      '\n\n3 label occurrences in changed lines; confirm each means its entry:\nrendered-view "rendered view": How a document looks once rendered.\n  a.md:1:1 "rendered view"\n  docs/view.md:1:12 "rendered view"\nterms-file "terms file": The workspace thesaurus file.\n  docs/view.md:1:1 "terms file"',
    ),
  );
});

test("3.2 the same change set can be checked again after fixing the introduced reject phrase", async () => {
  const options = { terms: BASE, documents: { "docs/view.md": "rendered view\nhtml preview\n" } };
  const changes = [{ path: "docs/view.md", before: "rendered view\n" }];
  const dependencies = depsOver(fakeWorkspace(options).io);
  const first = await runTerms({ action: "check", changes }, dependencies);
  assert.ok(!first.isError && first.text.startsWith("1 findings introduced"));
  options.documents["docs/view.md"] = "rendered view\nrendered view\n";
  const fixed = await runTerms({ action: "check", changes }, dependencies);
  assert.ok(!fixed.isError && fixed.text.startsWith("0 findings introduced"));
});

test("1.2 changes validate before workspace access, paths trimmed and before as given", async () => {
  const unavailable = fakeWorkspace({ gitFails: true });
  const cases: [TermsParams, string][] = [
    [{ action: "find", query: "x", changes: [] }, "changes is not valid for action find"],
    [
      { action: "check", query: "", changes: [{ path: "x", before: null }] },
      "query is not valid for action check",
    ],
    [
      { action: "check", changes: [{ path: "x", before: null }] },
      "changes[0].path must be a terms file path or a workspace path ending with .md",
    ],
    [
      { action: "check", changes: [{ path: "a.md", from: "bad", before: null }] },
      "changes[0].from must be a terms file path or a workspace path ending with .md",
    ],
    [
      {
        action: "check",
        changes: [{ path: "a.md", from: ".pi/pi-dent/terms.yaml", before: null }],
      },
      "changes[0].from must be the same terms file path as path",
    ],
    [
      { action: "check", changes: [{ path: "a.md", from: "b.md", before: null }] },
      "changes[0].from needs a before text",
    ],
    [
      { action: "check", changes: [{ path: "a.md", before: "\ud800" }] },
      "changes[0].before holds a lone surrogate",
    ],
    [
      {
        action: "check",
        changes: [
          { path: "a.md", before: null },
          { path: " a.md ", before: "" },
        ],
      },
      'changes[1].path repeats "a.md"',
    ],
    [
      {
        action: "check",
        changes: [
          { path: "a.md", before: "" },
          { path: "b.md", from: " a.md ", before: "" },
        ],
      },
      'changes[1].from repeats the base path "a.md"',
    ],
  ];
  for (const [params, text] of cases) {
    assert.deepEqual(await runTerms(params, depsOver(unavailable.io)), { isError: true, text });
  }
});

test("3.2 before is not trimmed, null changes is absent, and an empty change set is present", async () => {
  const dependencies = depsOver(
    fakeWorkspace({ terms: BASE, documents: { "docs/view.md": "rendered view" } }).io,
  );
  const replacement = await runTerms(
    { action: "check", changes: [{ path: "docs/view.md", before: " rendered view " }] },
    dependencies,
  );
  assert.ok(!replacement.isError && replacement.details.action === "check");
  assert.deepEqual(replacement.details.occurrences, [
    { id: "rendered-view", path: "docs/view.md", line: 1, column: 1, text: "rendered view" },
  ]);
  const absent = await runTerms({ action: "check", changes: null }, dependencies);
  const plain = await runTerms({ action: "check" }, dependencies);
  assert.deepEqual(absent, plain);
  const empty = await runTerms({ action: "check", changes: [] }, dependencies);
  assert.ok(!empty.isError && empty.details.action === "check");
  assert.ok(empty.text.startsWith("0 findings introduced · 0 changes"));
  assert.deepEqual(empty.details.occurrences, []);
});

test("2 moved and deleted files use supplied before texts even when individual file reads are unavailable", async () => {
  const fake = fakeWorkspace({
    terms: BASE,
    documents: {
      "docs/view.md": "rendered view",
      "docs/new.md": "html preview",
    },
  });
  const io: WorkspaceAccess = {
    ...fake.io,
    async document() {
      throw new Error("individual file reads are unavailable");
    },
  };
  const result = await runTerms(
    {
      action: "check",
      changes: [
        { path: "docs/new.md", from: "docs/old.md", before: "html preview" },
        { path: "docs/deleted.md", before: "html preview" },
      ],
    },
    depsOver(io),
  );
  assert.ok(!result.isError && result.details.action === "check");
  assert.deepEqual(result.details.findings, []);
  assert.deepEqual(result.details.occurrences, []);
});

test("1.1 changes item schema requires path and before, permits nullable from and no extra fields", () => {
  const schema = JSON.parse(JSON.stringify(TermsSchema));
  const array = schema.properties.changes.anyOf.find(
    (item: { type: string }) => item.type === "array",
  );
  assert.deepEqual(array.items, {
    type: "object",
    additionalProperties: false,
    required: ["path", "before"],
    properties: {
      path: { type: "string" },
      before: { anyOf: [{ type: "string" }, { type: "null" }] },
      from: { anyOf: [{ type: "string" }, { type: "null" }] },
    },
  });
});

test("2 date: the operation date is the local calendar date", () => {
  assert.equal(localDate(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(localDate(new Date(2026, 11, 31, 0, 1)), "2026-12-31");
});

// specs/terms-tool.md#find
test("3.1 find: uses: true lists prose occurrences and code-span uses with enclosing heading, and uses: false skips documents", async () => {
  const terms = [
    "terms:",
    "  - id: alpha",
    "    label: alpha",
    "    meaning: First letter.",
    "    owner: docs/a.md",
    "    group: Terms",
    "    key: shared",
    "    status: active",
    "    history:",
    "      - { date: 2024-01-01, op: add }",
    "  - id: beta",
    "    label: beta",
    "    meaning: Second letter.",
    "    owner: docs/a.md",
    "    group: Terms",
    "    key: local",
    "    status: active",
    "    history:",
    "      - { date: 2024-01-01, op: add }",
    "  - id: old",
    "    label: old term",
    "    meaning: Retired.",
    "    owner: docs/a.md",
    "    group: Terms",
    "    key: confusable",
    "    status: deprecated",
    "    reason: out-of-scope",
    "    history:",
    "      - { date: 2024-01-01, op: add }",
    "      - { date: 2024-02-01, op: deprecate, reason: out-of-scope }",
  ].join("\n");
  const docs = {
    "docs/a.md": [
      "Before heading alpha.",
      "",
      "# Section One",
      "",
      "Use `Alpha` and old term here.",
      "",
    ].join("\n"),
    "docs/b.md": "# Other\n\nAnother alpha.\n",
  };

  // uses: false / omitted does not read documents
  const noDocsIo: WorkspaceAccess = {
    ...fakeWorkspace({ terms, documents: docs }).io,
    async documents() {
      throw new Error("documents should not be read");
    },
  };
  const plain = await runTerms({ action: "find", query: "alpha", uses: false }, depsOver(noDocsIo));
  assert.equal(plain.isError, false);
  if (!plain.isError && plain.details.action === "find") {
    assert.equal(plain.details.uses, undefined);
  }

  const { io } = fakeWorkspace({ terms, documents: docs });
  const active = await runTerms({ action: "find", query: "alpha", uses: true }, depsOver(io));
  assert.equal(active.isError, false);
  assert.ok(!active.text.includes("uses: none"));
  assert.deepEqual(active.details, {
    action: "find",
    ids: ["alpha"],
    uses: [
      {
        id: "alpha",
        path: "docs/a.md",
        line: 1,
        column: 16,
        kind: "prose",
        text: "alpha",
        heading: null,
      },
      {
        id: "alpha",
        path: "docs/a.md",
        line: 5,
        column: 5,
        kind: "code",
        text: "Alpha",
        heading: "Section One",
      },
      {
        id: "alpha",
        path: "docs/b.md",
        line: 3,
        column: 9,
        kind: "prose",
        text: "alpha",
        heading: "Other",
      },
    ],
  });
  assert.ok(
    active.text.includes(
      '  uses: 3\n    docs/a.md:1:16 prose "alpha"\n    docs/a.md:5:5 code "Alpha" · "Section One"\n    docs/b.md:3:9 prose "alpha" · "Other"',
    ),
  );

  const none = await runTerms({ action: "find", query: "beta", uses: true }, depsOver(io));
  assert.equal(none.isError, false);
  assert.ok(none.text.includes("  uses: none"));
  assert.deepEqual(none.details, { action: "find", ids: ["beta"], uses: [] });

  const dep = await runTerms({ action: "find", query: "old", uses: true }, depsOver(io));
  assert.equal(dep.isError, false);
  assert.deepEqual(dep.details, {
    action: "find",
    ids: ["old"],
    uses: [
      {
        id: "old",
        path: "docs/a.md",
        line: 5,
        column: 17,
        kind: "prose",
        text: "old term",
        heading: "Section One",
      },
    ],
  });
});

// specs/terms-tool.md#validation and specs/terms-tool.md#check
test("3.2 check: paths validation and targeted prose checks", async () => {
  const { io } = fakeWorkspace({
    terms: BASE,
    documents: {
      "docs/view.md": "rendered view\n",
      "docs/other.md": "Use html preview here.\n",
      "docs/unused.md": "Use html preview too.\n",
    },
  });

  // Validation failures
  assert.deepEqual(
    await runTerms({ action: "check", paths: ["docs/other.md"], changes: [] }, depsOver(io)),
    { isError: true, text: "check takes paths or changes, not both" },
  );
  assert.deepEqual(await runTerms({ action: "check", paths: [] }, depsOver(io)), {
    isError: true,
    text: "paths must hold at least one path",
  });
  assert.deepEqual(await runTerms({ action: "check", paths: ["docs/other.txt"] }, depsOver(io)), {
    isError: true,
    text: "paths[0] must be a workspace path ending with .md",
  });
  assert.deepEqual(await runTerms({ action: "check", paths: ["../other.md"] }, depsOver(io)), {
    isError: true,
    text: "paths[0] must be a workspace path ending with .md",
  });
  assert.deepEqual(
    await runTerms({ action: "check", paths: ["docs/other.md", "docs/other.md"] }, depsOver(io)),
    { isError: true, text: 'paths[1] repeats "docs/other.md"' },
  );

  // Missing document fails without silent skip
  assert.deepEqual(await runTerms({ action: "check", paths: ["docs/missing.md"] }, depsOver(io)), {
    isError: true,
    text: "docs/missing.md is not a document",
  });

  // Targeted check does not call io.documents and skips file checks (e.g. T005)
  const singleOnlyIo: WorkspaceAccess = {
    ...io,
    async documents() {
      throw new Error("documents should not be read");
    },
  };
  const targeted = await runTerms(
    { action: "check", paths: ["docs/other.md"] },
    depsOver(singleOnlyIo),
  );
  assert.deepEqual(targeted, {
    isError: false,
    text: ["1 findings · 1 documents · 1 entries", `docs/other.md:1:5 P001 ${P001_TEXT}`].join(
      "\n",
    ),
    details: {
      action: "check",
      findings: [
        {
          path: "docs/other.md",
          line: 1,
          column: 5,
          code: "P001",
          message: P001_TEXT,
        },
      ],
    },
  });
});

// specs/terms.md#uses and specs/terms-tool.md#check
test("3.2 check: repeated unregistered code spans reported as advisory candidates", async () => {
  const { io } = fakeWorkspace({
    terms: BASE,
    documents: {
      "docs/view.md": "Use `rendered view` and `fooBar` and `---` and `once`.\n",
      "docs/other.md": "Use `fooBar` and `baz` and `rendered view`.\n",
      "docs/third.md": "Use `fooBar` and `baz`.\n",
    },
  });
  const result = await runTerms({ action: "check" }, depsOver(io));
  assert.equal(result.isError, false);
  assert.deepEqual(result.details, {
    action: "check",
    findings: [],
    candidates: [
      { text: "fooBar", paths: ["docs/other.md", "docs/third.md", "docs/view.md"] },
      { text: "baz", paths: ["docs/other.md", "docs/third.md"] },
    ],
  });
  assert.equal(
    result.text,
    [
      "0 findings · 3 documents · 1 entries",
      "",
      "2 unregistered code spans in 2 or more documents (advisory):",
      '  "fooBar" (3 documents: docs/other.md, docs/third.md, docs/view.md)',
      '  "baz" (2 documents: docs/other.md, docs/third.md)',
    ].join("\n"),
  );
});

// specs/terms-tool.md#validation and specs/terms-tool.md#find
test("1.2 validation and 3.1 find uses: edge cases", async () => {
  const { io } = fakeWorkspace({
    terms: BASE,
    documents: {
      "docs/view.md": "# H1\n\n`rendered views` and rendered view.\n\n# H2\n\nrendered view\n",
      "docs/other.md": "`html preview` and `rendered view`.\n",
    },
  });

  // Invalid fields on wrong actions and find without query/filter
  assert.deepEqual(await runTerms({ action: "check", uses: true }, depsOver(io)), {
    isError: true,
    text: "uses is not valid for action check",
  });
  assert.deepEqual(await runTerms({ action: "find", query: "x", paths: ["a.md"] }, depsOver(io)), {
    isError: true,
    text: "paths is not valid for action find",
  });
  assert.deepEqual(await runTerms({ action: "find", uses: true }, depsOver(io)), {
    isError: true,
    text: "action find requires query or a filter",
  });

  // Zero matching entries with uses: true
  const noMatch = await runTerms({ action: "find", query: "nope", uses: true }, depsOver(io));
  assert.deepEqual(noMatch, {
    isError: false,
    text: 'No entry matches "nope"',
    details: { action: "find", ids: [], uses: [] },
  });

  // Derived plural in code span does not count as a use
  const found = await runTerms({ action: "find", query: "rendered", uses: true }, depsOver(io));
  assert.equal(found.isError, false);
  if (!found.isError && found.details.action === "find") {
    assert.deepEqual(found.details.uses, [
      {
        id: "rendered-view",
        path: "docs/other.md",
        line: 1,
        column: 20,
        kind: "code",
        text: "rendered view",
        heading: null,
      },
      {
        id: "rendered-view",
        path: "docs/view.md",
        line: 3,
        column: 22,
        kind: "prose",
        text: "rendered view",
        heading: "H1",
      },
      {
        id: "rendered-view",
        path: "docs/view.md",
        line: 7,
        column: 1,
        kind: "prose",
        text: "rendered view",
        heading: "H2",
      },
    ]);
  }
});

// specs/terms-tool.md#validation, specs/terms-tool.md#workspace-access, and specs/terms-tool.md#check
test("3.2 check: paths edge cases, T001 warning, external owner skip, and git failure precedence", async () => {
  const brokenTerms = `${BASE}\n  - id: bad\n`;
  const fake = fakeWorkspace({
    terms: brokenTerms,
    documents: {
      "docs/a.md": "Use html preview.\n",
      "docs/b.md": "Use html preview.\n",
    },
    externalOwners: { "../ext.md": "ext" },
  });

  // Validation: empty item, NUL byte, trimmed duplicate, mutual exclusion before invalid changes
  assert.deepEqual(await runTerms({ action: "check", paths: [""] }, depsOver(fake.io)), {
    isError: true,
    text: "paths must hold non-empty strings",
  });
  assert.deepEqual(await runTerms({ action: "check", paths: ["a\u0000b.md"] }, depsOver(fake.io)), {
    isError: true,
    text: "paths[0] must be a workspace path ending with .md",
  });
  assert.deepEqual(
    await runTerms({ action: "check", paths: [" docs/a.md ", "docs/a.md"] }, depsOver(fake.io)),
    { isError: true, text: 'paths[1] repeats "docs/a.md"' },
  );
  assert.deepEqual(
    await runTerms(
      {
        action: "check",
        paths: ["docs/a.md"],
        changes: [{ path: "bad", before: null }],
      },
      depsOver(fake.io),
    ),
    { isError: true, text: "check takes paths or changes, not both" },
  );

  // External owner is not read when paths is set, and T001 warning is appended
  const noExtIo: WorkspaceAccess = {
    ...fake.io,
    async externalOwner() {
      throw new Error("externalOwner should not be read");
    },
  };
  const targeted = await runTerms(
    { action: "check", paths: ["docs/b.md", "docs/a.md"] },
    depsOver(noExtIo),
  );
  assert.equal(targeted.isError, false);
  assert.equal(
    targeted.text,
    [
      "2 findings · 2 documents · 2 entries",
      `docs/a.md:1:5 P001 ${P001_TEXT}`,
      `docs/b.md:1:5 P001 ${P001_TEXT}`,
      ".pi/pi-dent/terms.yaml has 8 T001 findings; run check",
    ].join("\n"),
  );

  // Git failure beats missing terms file on targeted check and find uses: true
  const gitFailsNoTerms: WorkspaceAccess = {
    ...fakeWorkspace({ gitFails: true }).io,
    async readTerms() {
      return undefined;
    },
  };
  assert.deepEqual(
    await runTerms({ action: "check", paths: ["docs/a.md"] }, depsOver(gitFailsNoTerms)),
    { isError: true, text: "git failed: boom" },
  );
  assert.deepEqual(
    await runTerms({ action: "find", query: "x", uses: true }, depsOver(gitFailsNoTerms)),
    { isError: true, text: "git failed: boom" },
  );
});

// specs/terms.md#uses and specs/terms-tool.md#check
test("3.2 check: advisory candidates exclude punctuation, single-doc repeats, and variants; tie-break by UTF-16", async () => {
  const { io } = fakeWorkspace({
    terms: BASE,
    documents: {
      "docs/a.md": "Use `---` and `single` `single` `single` and `html preview` and `zebra`.\n",
      "docs/b.md": "Use `---` and `html preview` and `alpha` and `zebra`.\n",
      "docs/c.md": "Use `alpha`.\n",
    },
  });
  const result = await runTerms({ action: "check" }, depsOver(io));
  assert.equal(result.isError, false);
  if (!result.isError && result.details.action === "check") {
    assert.deepEqual(result.details.candidates, [
      { text: "alpha", paths: ["docs/b.md", "docs/c.md"] },
      { text: "zebra", paths: ["docs/a.md", "docs/b.md"] },
    ]);
  }
  const withPaths = await runTerms({ action: "check", paths: ["docs/a.md"] }, depsOver(io));
  assert.equal(withPaths.isError, false);
  if (!withPaths.isError && withPaths.details.action === "check") {
    assert.equal(withPaths.details.candidates, undefined);
  }
});

// specs/terms.md#location-and-syntax, specs/terms.md#root, specs/terms.md#file-checks, and specs/terms-tool.md#actions
test("multi-thesaurus: discovery, scoping, T007 overlaps, find/check, and inference", async () => {
  const files = new Map<string, Uint8Array>();
  const written: { path: string; text: string }[] = [];
  const enc = new TextEncoder();
  const docs: Record<string, string> = {
    "docs/view.md": "rendered view\n",
    "docs/api/endpoint.md": "api endpoint and html preview\n",
    "docs/api/legacy.md": "old endpoint\n",
  };
  files.set("default", enc.encode(`terms:\n${RENDERED}`));
  files.set(
    "api",
    enc.encode(
      [
        "settings:",
        "  include:",
        "    - docs/api/**",
        "  exclude:",
        "    - docs/api/legacy.md",
        "terms:",
        "  - id: endpoint",
        "    label: api endpoint",
        "    meaning: An API endpoint.",
        "    owner: docs/api/endpoint.md",
        "    group: API",
        "    key: confusable",
        "    status: active",
        "    reject:",
        "      - old endpoint",
        "    history:",
        "      - { date: 2026-01-02, op: add }",
      ].join("\n") + "\n",
    ),
  );
  const io: WorkspaceAccess = {
    ...fakeWorkspace({ documents: docs }).io,
    async listTerms() {
      return files;
    },
    async writeTermsAt(_root, path, text) {
      written.push({ path, text });
    },
  };

  // Validation of thesaurus and include/exclude
  assert.deepEqual(
    await runTerms({ action: "find", query: "x", thesaurus: "BAD!" }, depsOver(io)),
    {
      isError: true,
      text: 'thesaurus must be "default" or match ^[a-z0-9]+(-[a-z0-9]+)*$',
    },
  );
  assert.deepEqual(
    await runTerms({ action: "update", thesaurus: "api", include: ["/abs/**"] }, depsOver(io)),
    { isError: true, text: "include[0] must be a valid glob pattern" },
  );

  // Full check: default governs docs/guide.md + docs/api/legacy.md (since api excluded legacy.md),
  // api governs docs/api/endpoint.md (so html preview in docs/api/endpoint.md is NOT P001 of default!)
  const fullCheck = await runTerms({ action: "check" }, depsOver(io));
  assert.equal(fullCheck.isError, false);
  if (!fullCheck.isError && fullCheck.details.action === "check") {
    assert.deepEqual(fullCheck.details.findings, []);
  }

  // Targeted check with paths routes each path to its governing thesaurus
  const targeted = await runTerms(
    { action: "check", paths: ["docs/api/endpoint.md", "docs/view.md"] },
    depsOver(io),
  );
  assert.equal(targeted.isError, false);
  if (!targeted.isError && targeted.details.action === "check") {
    assert.deepEqual(targeted.details.findings, []);
  }

  // Find without thesaurus searches all thesauri and tags named entries
  const foundAll = await runTerms({ action: "find", query: "endpoint" }, depsOver(io));
  assert.equal(foundAll.isError, false);
  assert.ok(
    foundAll.text.includes(
      'endpoint "api endpoint" · active · confusable · API · owner docs/api/endpoint.md · thesaurus api',
    ),
  );

  // Add infers target thesaurus from owner's scope
  const added = await runTerms(
    {
      action: "add",
      id: "rate-limit",
      label: "rate limit",
      meaning: "Maximum request rate.",
      owner: "docs/api/endpoint.md",
      group: "API",
      key: "confusable",
    },
    depsOver(io),
  );
  assert.equal(added.isError, false);
  assert.ok(added.text.includes("· .pi/pi-dent/terms.api.yaml written"));
  assert.equal(written.at(-1)?.path, ".pi/pi-dent/terms.api.yaml");

  // id-based mutation infers target thesaurus
  const renamed = await runTerms(
    { action: "rename", id: "endpoint", label: "http endpoint" },
    depsOver(io),
  );
  assert.equal(renamed.isError, false);
  assert.ok(renamed.text.includes("· .pi/pi-dent/terms.api.yaml written"));

  // Overlapping scopes produce T007 on both thesauri and reject inferred add
  files.set(
    "default",
    enc.encode(["settings:", "  include:", "    - docs/**", `terms:\n${RENDERED}`].join("\n")),
  );
  const overlapCheck = await runTerms({ action: "check" }, depsOver(io));
  assert.equal(overlapCheck.isError, false);
  if (!overlapCheck.isError && overlapCheck.details.action === "check") {
    const t007 = overlapCheck.details.findings.filter((f) => f.code === "T007");
    assert.equal(t007.length, 2);
    assert.equal(t007[0]?.path, ".pi/pi-dent/terms.api.yaml");
    assert.equal(t007[0]?.message, "scope overlaps default on docs/api/endpoint.md");
    assert.equal(t007[1]?.path, ".pi/pi-dent/terms.yaml");
    assert.equal(t007[1]?.message, "scope overlaps api on docs/api/endpoint.md");
  }
  const ambiguousAdd = await runTerms(
    {
      action: "add",
      id: "rate-limit",
      label: "rate limit",
      meaning: "Maximum request rate.",
      owner: "docs/api/endpoint.md",
      group: "API",
      key: "confusable",
    },
    depsOver(io),
  );
  assert.deepEqual(ambiguousAdd, {
    isError: true,
    text: "owner docs/api/endpoint.md matches multiple thesauri (default, api); pass thesaurus",
  });
});

// specs/terms-tool.md#find, specs/terms-tool.md#validation, specs/terms-tool.md#operations, and specs/terms-tool.md#check
test("multi-thesaurus: edge cases (find scope, update settings, default exclude, writeTermsAt safety, real FS)", async (t) => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { realWorkspace } = await import("../lib/workspace.ts");
  const exec = promisify(execFile);

  const enc = new TextEncoder();
  const files = new Map<string, Uint8Array>([
    [
      "default",
      enc.encode(
        ["settings:", "  exclude:", "    - docs/excluded.md", `terms:\n${RENDERED}`].join("\n"),
      ),
    ],
    [
      "api",
      enc.encode(
        [
          "settings:",
          "  include:",
          "    - docs/api/**",
          "terms:",
          "  - id: rendered-view",
          "    label: rendered view",
          "    meaning: API rendered view.",
          "    owner: docs/api/a.md",
          "    group: API",
          "    key: confusable",
          "    status: active",
          "    history:",
          "      - { date: 2026-01-02, op: add }",
        ].join("\n") + "\n",
      ),
    ],
  ]);
  const docs: Record<string, string> = {
    "docs/view.md": "rendered view and `cand`.\n",
    "docs/excluded.md": "rendered view and html preview.\n",
    "docs/api/a.md": "rendered view and `cand`.\n",
    "docs/api/b.md": "`apiOnly`.\n",
    "docs/api/c.md": "`apiOnly`.\n",
  };
  const io: WorkspaceAccess = {
    ...fakeWorkspace({ documents: docs }).io,
    async listTerms() {
      return files;
    },
    async writeTermsAt(_root, path, text) {
      const name = path === ".pi/pi-dent/terms.yaml" ? "default" : "api";
      files.set(name, enc.encode(text));
    },
  };

  // find with thesaurus: "default" and uses: true must NOT include docs/api/a.md
  const foundDefault = await runTerms(
    { action: "find", query: "rendered", thesaurus: "default", uses: true },
    depsOver(io),
  );
  assert.equal(foundDefault.isError, false);
  if (!foundDefault.isError && foundDefault.details.action === "find") {
    assert.deepEqual(
      foundDefault.details.uses?.map((u) => u.path),
      ["docs/view.md"],
    );
  }

  // update with include + entry-level field without id is rejected
  assert.deepEqual(
    await runTerms({ action: "update", include: [], meaning: "ignored" }, depsOver(io)),
    { isError: true, text: "action update requires id" },
  );

  // update settings-only without thesaurus when multiple thesauri exist is rejected
  assert.deepEqual(await runTerms({ action: "update", include: [] }, depsOver(io)), {
    isError: true,
    text: "action update requires thesaurus when multiple thesauri exist",
  });

  // update settings-only on absent named thesaurus refuses
  assert.deepEqual(
    await runTerms({ action: "update", thesaurus: "missing", include: ["x/**"] }, depsOver(io)),
    { isError: true, text: "no terms file at .pi/pi-dent/terms.missing.yaml" },
  );

  // check with thesaurus: "api" scopes candidates to api's scope only ("apiOnly", not "cand")
  const apiCheck = await runTerms({ action: "check", thesaurus: "api" }, depsOver(io));
  assert.equal(apiCheck.isError, false);
  if (!apiCheck.isError && apiCheck.details.action === "check") {
    assert.deepEqual(apiCheck.details.candidates, [
      { text: "apiOnly", paths: ["docs/api/b.md", "docs/api/c.md"] },
    ]);
  }

  // rename on single default with exclude does not emit occurrences from excluded doc
  const defaultBytes = files.get("default");
  assert.ok(defaultBytes !== undefined);
  const singleDefaultIo: WorkspaceAccess = {
    ...fakeWorkspace({ documents: docs }).io,
    async listTerms() {
      return new Map([["default", defaultBytes]]);
    },
    async writeTermsAt() {},
  };
  const renamed = await runTerms(
    { action: "rename", id: "rendered-view", label: "display view" },
    depsOver(singleDefaultIo),
  );
  assert.equal(renamed.isError, false);
  if (!renamed.isError && renamed.details.action === "rename") {
    assert.deepEqual(
      renamed.details.edits.map((e) => e.path),
      ["docs/api/a.md", "docs/view.md"],
    );
  }

  // writeTermsAt safety: never fall back to writeTerms for a named thesaurus
  const noWriteAtIo: WorkspaceAccess = {
    ...fakeWorkspace({ documents: docs }).io,
    async listTerms() {
      return files;
    },
  };
  const unsafeWrite = await runTerms(
    { action: "update", thesaurus: "api", exclude: ["docs/api/b.md"] },
    depsOver(noWriteAtIo),
  );
  assert.deepEqual(unsafeWrite, {
    isError: true,
    text: "cannot write .pi/pi-dent/terms.api.yaml: writeTermsAt is not supported",
  });

  // Real filesystem discovery: ignores terms.default.yaml, supports named-only, preserves default
  const repo = await mkdtemp(join(tmpdir(), "pi-dent-terms-multi-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await exec("git", ["init", "-q"], { cwd: repo });
  await mkdir(join(repo, ".pi", "pi-dent"), { recursive: true });
  await mkdir(join(repo, "docs", "api"), { recursive: true });
  await writeFile(join(repo, "docs", "api", "a.md"), "api term\n");
  await writeFile(join(repo, ".pi", "pi-dent", "terms.default.yaml"), "ignored: true\n");
  await exec("git", ["add", "."], { cwd: repo });
  const realDeps: TermsDependencies = { cwd: repo, io: realWorkspace, today: () => "2026-11-14" };
  const createdNamed = await runTerms(
    {
      action: "add",
      thesaurus: "api",
      include: ["docs/api/**"],
      id: "api-term",
      label: "api term",
      meaning: "An API term.",
      owner: "docs/api/a.md",
      group: "API",
      key: "confusable",
    },
    realDeps,
  );
  assert.equal(createdNamed.isError, false);
  const discovered = await realWorkspace.listTerms?.(repo);
  assert.ok(discovered !== undefined);
  assert.deepEqual([...discovered.keys()], ["api"]);
  const onDisk = await readFile(join(repo, ".pi", "pi-dent", "terms.api.yaml"), "utf8");
  assert.ok(onDisk.includes('include:\n    - "docs/api/**"'));
});
