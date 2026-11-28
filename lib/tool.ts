/**
 * The `Terms` tool (specs/terms-tool.md): its parameter schema
 * (specs/terms-tool.md#parameter-schema), its model-facing texts
 * (specs/terms-tool.md#model-facing-texts), the validation of a call
 * (specs/terms-tool.md#validation), and its actions over the terms file
 * (specs/terms-tool.md#workspace-access and specs/terms-tool.md#actions).
 *
 * `runTerms` is the core. It takes the workspace access and the date as dependencies, so it needs
 * neither a host nor a clock; `createTermsTool` registers it with the host.
 */

import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import {
  checkMultiWorkspace,
  entryUses,
  isExternalOwner,
  proseFindings,
  analyseWorkspace,
  type EntryUse,
  type ProseFinding,
  type RepeatedCodeSpan,
} from "./checks.ts";
import {
  checkChangesMulti,
  isWorkspacePath,
  validateChanges,
  type Change,
  type LabelOccurrence,
} from "./changes.ts";
import {
  runOperation,
  updateScopeSettings,
  type Edit,
  type OperationParams,
  type OperationSummary,
  type RejectCandidate,
} from "./operations.ts";
import { computeScopes } from "./scope.ts";
import {
  TERMS_PATH,
  isValidGlob,
  parseTermsFile,
  termsFilePath,
  type Entry,
  type EntryRecord,
  type Key,
  type Status,
  type TermsFile,
} from "./terms-file.ts";
import { compareFindings, compareUtf16, findingText, normalise, quote } from "./text.ts";
import {
  TermsError,
  discoverTerms,
  writeTermsFileAt,
  type DiscoveredTerms,
  type WorkspaceAccess,
} from "./workspace.ts";

// ---------------------------------------------------------------------------
// Schema (specs/terms-tool.md#parameter-schema) and model-facing texts (specs/terms-tool.md#model-facing-texts)
// ---------------------------------------------------------------------------

/** The model-facing `description` of the tool (specs/terms-tool.md#model-facing-texts). */
export const TERMS_DESCRIPTION = `Manage this workspace's thesauri in .pi/pi-dent/terms.yaml ("default") and .pi/pi-dent/terms.<name>.yaml (named), one preferred label per concept and no synonyms, and check the workspace's Markdown documents against them. Pass thesaurus to target a specific thesaurus, or omit it to search/check all thesauri or infer the target from owner, path, or id; pass include/exclude on add, update, or import to configure a thesaurus's document scope. find looks entries up by id, label, reject phrase, form, or meaning, optionally filtered by status, key, group, or owner (a filter alone lists every entry it admits), and lists each match with its meaning, status, owner, and related entries; use it to learn what a term means and before writing a domain term you are unsure of; with uses: true, it also lists each match's prose occurrences and code-span uses with line, column, and enclosing heading. check reports findings for the terms files and for every Markdown document not ignored by git, plus repeated unregistered code spans as advisory candidates; with paths, it runs prose checks on those documents only; with changes, each the changed file's path, its text before the change (null when new), and from when moved, it reports only the findings the changes introduced and lists label occurrences on changed lines, to confirm each means its entry; list every file you changed, .pi/pi-dent/terms.yaml included after an operation, and keep each before text the same across checks. add, update, rename, merge, split, deprecate, and reown change the terms file and record the change in each changed entry's history; ids are never removed. update changes an active entry's key, meaning, reject phrases, or symmetric distinguish relations, recording a replaced meaning in history, and with status active returns a deprecated entry to active; give at least one effective change. local entries are used only by their owner. An entire normalised code span matching an active label or form, or its capitalised variant, counts as a use, never an occurrence to rewrite. Owners can be workspace-relative paths with leading ../ for external files. import fills an empty terms file from a Markdown table with the columns Term, Meaning, Owner, and Avoid or distinguish. No action edits a document: the result lists the occurrences to rewrite, with a suggested text where there is one; apply them with your edit tool. To keep one occurrence on purpose, put <!-- terms-ignore P001: reason --> (or P002) on its line or as a standalone comment before it; a standalone comment targets the first nonblank line after its block.`;

/** The model-facing `promptSnippet` of the tool (specs/terms-tool.md#model-facing-texts). */
export const TERMS_PROMPT_SNIPPET = "Look up, check, and change the workspace's thesaurus of terms";

const ACTION_DESCRIPTION =
  "find: look entries up. check: report findings. add, update, rename, merge, split, deprecate, reown, import: change the terms file.";

const FIELD_DESCRIPTIONS = {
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
  group: "For add: the group the entry is listed under. For find: list only entries in this group.",
  key: "For add (required) or update (optional): shared for use by two or more documents, confusable for one or more, local for use only by the owner. For find: list only entries with this key.",
  status:
    "For find: list only active or only deprecated entries. For update: active returns a deprecated entry to active; the other update fields apply as well.",
  addReject: "For update: specific reject phrases to add; already-present phrases are refused.",
  removeReject: "For update: reject phrases to remove; missing phrases are refused.",
  addDistinguish:
    "For update: existing ids to distinguish from, on both entries; self and existing relations are refused.",
  removeDistinguish:
    "For update: ids to stop distinguishing from, on both entries; missing relations are refused.",
  reject: "For add: specific phrases that must not be used for this concept; never ordinary words.",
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
} as const;

const optionalString = (description: string) =>
  Type.Optional(Type.Union([Type.String(), Type.Null()], { description }));

const optionalStrings = (description: string) =>
  Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()], { description }));

/** The parameter schema of the tool (specs/terms-tool.md#parameter-schema). */
export const TermsSchema = Type.Object(
  {
    action: Type.Union(
      [
        Type.Literal("find"),
        Type.Literal("check"),
        Type.Literal("add"),
        Type.Literal("update"),
        Type.Literal("rename"),
        Type.Literal("merge"),
        Type.Literal("split"),
        Type.Literal("deprecate"),
        Type.Literal("reown"),
        Type.Literal("import"),
      ],
      { description: ACTION_DESCRIPTION },
    ),
    thesaurus: optionalString(FIELD_DESCRIPTIONS.thesaurus),
    include: optionalStrings(FIELD_DESCRIPTIONS.include),
    exclude: optionalStrings(FIELD_DESCRIPTIONS.exclude),
    query: optionalString(FIELD_DESCRIPTIONS.query),
    uses: Type.Optional(
      Type.Union([Type.Boolean(), Type.Null()], { description: FIELD_DESCRIPTIONS.uses }),
    ),
    id: optionalString(FIELD_DESCRIPTIONS.id),
    label: optionalString(FIELD_DESCRIPTIONS.label),
    meaning: optionalString(FIELD_DESCRIPTIONS.meaning),
    owner: optionalString(FIELD_DESCRIPTIONS.owner),
    group: optionalString(FIELD_DESCRIPTIONS.group),
    key: Type.Optional(
      Type.Union(
        [Type.Literal("shared"), Type.Literal("confusable"), Type.Literal("local"), Type.Null()],
        {
          description: FIELD_DESCRIPTIONS.key,
        },
      ),
    ),
    status: Type.Optional(
      Type.Union([Type.Literal("active"), Type.Literal("deprecated"), Type.Null()], {
        description: FIELD_DESCRIPTIONS.status,
      }),
    ),
    reject: optionalStrings(FIELD_DESCRIPTIONS.reject),
    distinguish: optionalStrings(FIELD_DESCRIPTIONS.distinguish),
    addReject: optionalStrings(FIELD_DESCRIPTIONS.addReject),
    removeReject: optionalStrings(FIELD_DESCRIPTIONS.removeReject),
    addDistinguish: optionalStrings(FIELD_DESCRIPTIONS.addDistinguish),
    removeDistinguish: optionalStrings(FIELD_DESCRIPTIONS.removeDistinguish),
    forms: optionalStrings(FIELD_DESCRIPTIONS.forms),
    into: optionalStrings(FIELD_DESCRIPTIONS.into),
    reason: Type.Optional(
      Type.Union([Type.Literal("renamed"), Type.Literal("out-of-scope"), Type.Null()], {
        description: FIELD_DESCRIPTIONS.reason,
      }),
    ),
    replacedBy: optionalStrings(FIELD_DESCRIPTIONS.replacedBy),
    path: optionalString(FIELD_DESCRIPTIONS.path),
    changes: Type.Optional(
      Type.Union(
        [
          Type.Array(
            Type.Object(
              {
                path: Type.String(),
                before: Type.Union([Type.String(), Type.Null()]),
                from: Type.Optional(Type.Union([Type.String(), Type.Null()])),
              },
              { additionalProperties: false },
            ),
          ),
          Type.Null(),
        ],
        { description: FIELD_DESCRIPTIONS.changes },
      ),
    ),
    paths: optionalStrings(FIELD_DESCRIPTIONS.paths),
  },
  { additionalProperties: false },
);

/** The parameters of a call, as the schema admits them. */
export type TermsParams = Static<typeof TermsSchema>;

export type Action = TermsParams["action"];

/** The operations of specs/terms-tool.md#operations, the actions that change the terms file. */
export type OperationAction = Exclude<Action, "find" | "check">;

/** The parameter fields, in the table order of specs/terms-tool.md#parameter-schema. */
type Field =
  | "thesaurus"
  | "include"
  | "exclude"
  | "query"
  | "uses"
  | "id"
  | "label"
  | "meaning"
  | "owner"
  | "group"
  | "key"
  | "status"
  | "reject"
  | "distinguish"
  | "addReject"
  | "removeReject"
  | "addDistinguish"
  | "removeDistinguish"
  | "forms"
  | "into"
  | "reason"
  | "replacedBy"
  | "path"
  | "changes"
  | "paths";

const FIELDS: readonly Field[] = [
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
];

const STRING_FIELDS: readonly Field[] = [
  "thesaurus",
  "query",
  "id",
  "label",
  "meaning",
  "owner",
  "group",
  "path",
];

const LIST_FIELDS = [
  "include",
  "exclude",
  "reject",
  "distinguish",
  "addReject",
  "removeReject",
  "addDistinguish",
  "removeDistinguish",
  "forms",
  "into",
  "replacedBy",
  "paths",
] as const;

/** The fields each action accepts (specs/terms-tool.md#parameter-schema). */
const ACCEPTS: Record<Action, readonly Field[]> = {
  find: ["thesaurus", "query", "uses", "status", "key", "group", "owner"],
  check: ["thesaurus", "changes", "paths"],
  add: [
    "thesaurus",
    "include",
    "exclude",
    "id",
    "label",
    "meaning",
    "owner",
    "group",
    "key",
    "reject",
    "distinguish",
    "forms",
  ],
  update: [
    "thesaurus",
    "include",
    "exclude",
    "id",
    "status",
    "key",
    "meaning",
    "addReject",
    "removeReject",
    "addDistinguish",
    "removeDistinguish",
  ],
  rename: ["thesaurus", "id", "label", "forms"],
  merge: ["thesaurus", "id", "into"],
  split: ["thesaurus", "id", "into"],
  deprecate: ["thesaurus", "id", "reason", "replacedBy"],
  reown: ["thesaurus", "id", "owner"],
  import: ["thesaurus", "include", "exclude", "path"],
};

/** The fields each action requires (specs/terms-tool.md#parameter-schema). */
const REQUIRED: Record<Action, readonly Field[]> = {
  find: [],
  check: [],
  add: ["id", "label", "meaning", "owner", "group", "key"],
  update: [],
  rename: ["id", "label"],
  merge: ["id", "into"],
  split: ["id", "into"],
  deprecate: ["id", "reason"],
  reown: ["id", "owner"],
  import: ["path"],
};

// ---------------------------------------------------------------------------
// Arguments and validation (specs/terms-tool.md#validation)
// ---------------------------------------------------------------------------

/** A call's arguments with null counted as absent and strings other than `before` trimmed. */
interface Args {
  readonly action: Action;
  readonly thesaurus?: string | undefined;
  readonly include?: readonly string[] | undefined;
  readonly exclude?: readonly string[] | undefined;
  readonly query?: string | undefined;
  readonly uses?: boolean | undefined;
  readonly id?: string | undefined;
  readonly label?: string | undefined;
  readonly meaning?: string | undefined;
  readonly owner?: string | undefined;
  readonly group?: string | undefined;
  readonly key?: Key | undefined;
  readonly status?: Status | undefined;
  readonly reject?: readonly string[] | undefined;
  readonly distinguish?: readonly string[] | undefined;
  readonly addReject?: readonly string[] | undefined;
  readonly removeReject?: readonly string[] | undefined;
  readonly addDistinguish?: readonly string[] | undefined;
  readonly removeDistinguish?: readonly string[] | undefined;
  readonly forms?: readonly string[] | undefined;
  readonly into?: readonly string[] | undefined;
  readonly reason?: "renamed" | "out-of-scope" | undefined;
  readonly replacedBy?: readonly string[] | undefined;
  readonly path?: string | undefined;
  readonly changes?: readonly Change[] | undefined;
  readonly paths?: readonly string[] | undefined;
}

/** Removes leading and trailing white space (specs/terms.md#phrases). */
function trimmed(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

/** A value with null made absent. */
function given<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

function trimmedText(value: string | null | undefined): string | undefined {
  const present = given(value);
  return present === undefined ? undefined : trimmed(present);
}

function list(value: readonly string[] | null | undefined): string[] | undefined {
  const present = given(value);
  return present === undefined ? undefined : present.map((item) => trimmed(item));
}

/**
 * Nulls made absent and strings other than `before` trimmed (specs/terms-tool.md#parameter-schema
 * and specs/terms-tool.md#validation).
 */
export function cleanArgs(params: TermsParams): Args {
  return {
    action: params.action,
    thesaurus: trimmedText(params.thesaurus),
    include: list(params.include),
    exclude: list(params.exclude),
    query: trimmedText(params.query),
    uses: given(params.uses),
    id: trimmedText(params.id),
    label: trimmedText(params.label),
    meaning: trimmedText(params.meaning),
    owner: trimmedText(params.owner),
    group: trimmedText(params.group),
    key: given(params.key),
    status: given(params.status),
    reject: list(params.reject),
    distinguish: list(params.distinguish),
    addReject: list(params.addReject),
    removeReject: list(params.removeReject),
    addDistinguish: list(params.addDistinguish),
    removeDistinguish: list(params.removeDistinguish),
    forms: list(params.forms),
    into: list(params.into),
    reason: given(params.reason),
    replacedBy: list(params.replacedBy),
    path: trimmedText(params.path),
    changes: given(params.changes)?.map((change) => ({
      path: trimmed(change.path),
      before: change.before,
      ...(change.from == null ? {} : { from: trimmed(change.from) }),
    })),
    paths: list(params.paths),
  };
}

/** The error text of the first failing check of specs/terms-tool.md#validation, or `undefined` when none fails. */
export function validate(args: Args): string | undefined {
  const { action } = args;
  for (const field of FIELDS) {
    if (args[field] !== undefined && !ACCEPTS[action].includes(field)) {
      return `${field} is not valid for action ${action}`;
    }
  }
  for (const field of FIELDS) {
    if (REQUIRED[action].includes(field) && args[field] === undefined) {
      return `action ${action} requires ${field}`;
    }
  }
  if (
    action === "update" &&
    args.id === undefined &&
    ((args.include === undefined && args.exclude === undefined) ||
      args.status !== undefined ||
      args.key !== undefined ||
      args.meaning !== undefined ||
      args.addReject !== undefined ||
      args.removeReject !== undefined ||
      args.addDistinguish !== undefined ||
      args.removeDistinguish !== undefined)
  ) {
    return "action update requires id";
  }
  for (const field of STRING_FIELDS) {
    if (args[field] === "") return `${field} must be a non-empty string`;
  }
  for (const field of LIST_FIELDS) {
    const items = args[field];
    if (items !== undefined && items.includes("")) {
      return `${field} must hold non-empty strings`;
    }
  }
  if (action === "merge" && args.into?.length !== 1) {
    return "merge takes exactly one id in into";
  }
  if (
    action === "find" &&
    args.query === undefined &&
    args.status === undefined &&
    args.key === undefined &&
    args.group === undefined &&
    args.owner === undefined
  ) {
    return "action find requires query or a filter";
  }
  if (action === "update" && args.status === "deprecated") {
    return "update takes status active only; use deprecate";
  }
  if (action === "check" && args.paths !== undefined && args.changes !== undefined) {
    return "check takes paths or changes, not both";
  }
  if (args.changes !== undefined) {
    const problem = validateChanges(args.changes);
    if (problem !== undefined) return problem;
  }
  if (args.paths !== undefined) {
    if (args.paths.length === 0) return "paths must hold at least one path";
    const seen = new Set<string>();
    for (const [i, p] of args.paths.entries()) {
      if (!p.endsWith(".md") || !isWorkspacePath(p)) {
        return `paths[${i}] must be a workspace path ending with .md`;
      }
      if (seen.has(p)) {
        return `paths[${i}] repeats ${quote(p)}`;
      }
      seen.add(p);
    }
  }
  if (
    args.thesaurus !== undefined &&
    args.thesaurus !== "default" &&
    !/^[a-z0-9]+(-[a-z0-9]+)*$/u.test(args.thesaurus)
  ) {
    return 'thesaurus must be "default" or match ^[a-z0-9]+(-[a-z0-9]+)*$';
  }
  for (const field of ["include", "exclude"] as const) {
    const patterns = args[field];
    if (patterns === undefined) continue;
    for (const [i, pattern] of patterns.entries()) {
      if (!isValidGlob(pattern)) {
        return `${field}[${i}] must be a valid glob pattern`;
      }
    }
  }
  return undefined;
}

/** A value that validation has shown to be present. */
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("a validated argument is absent");
  return value;
}

// ---------------------------------------------------------------------------
// Outcomes and details (specs/terms-tool.md#actions)
// ---------------------------------------------------------------------------

/** The details of a finding in `check` (specs/terms-tool.md#check). */
export interface FindingDetail {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly message: string;
}

/** The details of an edit list item (specs/terms-tool.md#operations). */
export interface EditDetail {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly old: string;
  readonly new: string | null;
}

/** The details of a result (specs/terms-tool.md#actions). */
export type TermsDetails =
  | {
      readonly action: "find";
      readonly ids: readonly string[];
      readonly uses?: readonly EntryUse[];
    }
  | {
      readonly action: "check";
      readonly findings: readonly FindingDetail[];
      readonly occurrences?: readonly Pick<
        LabelOccurrence,
        "id" | "path" | "line" | "column" | "text"
      >[];
      readonly candidates?: readonly RepeatedCodeSpan[];
    }
  | {
      readonly action: OperationAction;
      readonly edits: readonly EditDetail[];
      readonly candidates?: readonly { readonly id: string; readonly text: string }[];
      readonly localIds?: readonly string[];
    };

/** The outcome of a call: a tool error with its text, or a result with its text and details. */
export type TermsOutcome =
  | { readonly isError: true; readonly text: string }
  | { readonly isError: false; readonly text: string; readonly details: TermsDetails };

/** The inputs of a call beyond its parameters (specs/terms-tool.md#workspace-access). */
export interface TermsDependencies {
  /** The invoking session's working directory. */
  readonly cwd: string;
  readonly io: WorkspaceAccess;
  /** The current calendar date in the local time zone, `YYYY-MM-DD`. */
  readonly today: () => string;
  /** The call's abort signal; a Git command it fires while running ends the call (specs/terms-tool.md#workspace-access). */
  readonly signal?: AbortSignal | undefined;
}

const NO_TERMS_FILE = `no terms file at ${TERMS_PATH}`;

function failure(text: string): TermsOutcome {
  return { isError: true, text };
}

function success(lines: readonly string[], details: TermsDetails): TermsOutcome {
  return { isError: false, text: lines.join("\n"), details };
}

/** A call's outcome as the host's tool result (specs/terms-tool.md#package-and-registration). */
export function toToolResult(outcome: TermsOutcome): AgentToolResult<TermsDetails | undefined> {
  if (outcome.isError) {
    return { content: [{ type: "text", text: outcome.text }], details: undefined, isError: true };
  }
  return { content: [{ type: "text", text: outcome.text }], details: outcome.details };
}

// ---------------------------------------------------------------------------
// Core (specs/terms-tool.md#workspace-access and specs/terms-tool.md#actions)
// ---------------------------------------------------------------------------

/**
 * Runs a call (specs/terms-tool.md#validation, specs/terms-tool.md#workspace-access, and
 * specs/terms-tool.md#actions): validation first, then the workspace and the action.
 */
export async function runTerms(
  params: TermsParams,
  dependencies: TermsDependencies,
): Promise<TermsOutcome> {
  const args = cleanArgs(params);
  const problem = validate(args);
  if (problem !== undefined) return failure(problem);
  try {
    return await perform(args, dependencies);
  } catch (error) {
    if (error instanceof TermsError) return failure(error.message);
    throw error;
  }
}

async function perform(args: Args, dependencies: TermsDependencies): Promise<TermsOutcome> {
  const { cwd, io, signal } = dependencies;
  const root = await io.root(cwd, signal);
  if (args.action === "find") {
    const docs = args.uses === true ? await io.documents(root, signal) : undefined;
    const discovered = await discoverTerms(io, root);
    const selected = selectThesauri(discovered, args.thesaurus);
    if ("error" in selected) return failure(selected.error);
    return findMulti(args, discovered, selected.list, docs);
  }
  if (args.action === "check") {
    if (args.paths !== undefined) {
      const targeted = new Map<string, string>();
      let missingPath: string | undefined;
      for (const path of args.paths) {
        const text = await io.document(root, path, signal);
        if (text === undefined) {
          missingPath ??= path;
        } else {
          targeted.set(path, text);
        }
      }
      const discovered = await discoverTerms(io, root);
      const selected = selectThesauri(discovered, args.thesaurus);
      if ("error" in selected) return failure(selected.error);
      if (missingPath !== undefined) return failure(`${missingPath} is not a document`);
      return checkPathsMulti(discovered, targeted, args.thesaurus);
    }
    const documents = await io.documents(root, signal);
    const discovered = await discoverTerms(io, root);
    const selected = selectThesauri(discovered, args.thesaurus);
    if ("error" in selected) return failure(selected.error);
    const onlyNames = args.thesaurus === undefined ? undefined : new Set([args.thesaurus]);
    return checkMulti(
      discovered,
      documents,
      await gatherExternalOwnersMulti(selected.list, root, io),
      args.changes,
      onlyNames,
    );
  }
  const documents = await io.documents(root, signal);
  const discovered = await discoverTerms(io, root);
  return operateMulti(args, args.action, root, discovered, documents, dependencies);
}

function selectThesauri(
  discovered: readonly DiscoveredTerms[],
  requested: string | undefined,
): { readonly list: readonly DiscoveredTerms[] } | { readonly error: string } {
  if (requested !== undefined) {
    const found = discovered.find((d) => d.name === requested);
    if (found === undefined) return { error: `no terms file at ${termsFilePath(requested)}` };
    return { list: [found] };
  }
  if (discovered.length === 0) return { error: NO_TERMS_FILE };
  return { list: discovered };
}

// --- find (specs/terms-tool.md#find) ----------------------------------------------------

interface MatchedEntry {
  readonly thesaurus: string;
  readonly entry: Entry;
  readonly terms: TermsFile;
  readonly byId: ReadonlyMap<string, Entry>;
}

function findMulti(
  args: Args,
  allDiscovered: readonly DiscoveredTerms[],
  selected: readonly DiscoveredTerms[],
  documents?: ReadonlyMap<string, string>,
): TermsOutcome {
  const query = args.query === undefined ? undefined : normalise(args.query);
  const group = args.group === undefined ? undefined : normalise(args.group);
  const parsed = selected.map((d) => ({
    name: d.name,
    path: d.path,
    terms: parseTermsFile(d.bytes, d.path),
  }));
  const matching: MatchedEntry[] = [];
  for (const t of parsed) {
    const byId = new Map<string, Entry>(
      t.terms.entries.map((record) => [record.entry.id, record.entry]),
    );
    for (const record of t.terms.entries) {
      if (matches(record.entry, args, query, group)) {
        matching.push({ thesaurus: t.name, entry: record.entry, terms: t.terms, byId });
      }
    }
  }
  const ordered =
    query === undefined
      ? matching.toSorted((a, b) => compareUtf16(a.entry.id, b.entry.id))
      : labelFirstMatched(matching, query);
  const search = searchText(args, query, group);
  const includeUses = args.uses === true && documents !== undefined;
  const usesByKey = new Map<string, EntryUse[]>();
  if (includeUses && ordered.length > 0 && documents !== undefined) {
    const allParsed = allDiscovered.map((d) => ({
      name: d.name,
      settings: parseTermsFile(d.bytes, d.path).settings,
    }));
    const scopes = computeScopes(allParsed, documents.keys());
    for (const t of parsed) {
      const ids = new Set(ordered.filter((m) => m.thesaurus === t.name).map((m) => m.entry.id));
      if (ids.size === 0) continue;
      const scope = scopes.get(t.name);
      const scopedDocs =
        scope === undefined
          ? documents
          : new Map([...documents].filter(([path]) => scope.has(path)));
      for (const [id, uses] of entryUses(t.terms, scopedDocs, ids)) {
        usesByKey.set(`${t.name}\0${id}`, uses);
      }
    }
  }

  const lines: string[] = [];
  if (ordered.length === 0) {
    lines.push(`No entry matches ${search}`);
  } else {
    lines.push(`${ordered.length} entries match ${search}:`);
    for (const m of ordered) {
      const key = `${m.thesaurus}\0${m.entry.id}`;
      for (const line of entryLines(
        m.entry,
        m.terms,
        m.byId,
        includeUses ? (usesByKey.get(key) ?? []) : undefined,
        m.thesaurus === "default" ? undefined : m.thesaurus,
      )) {
        lines.push(line);
      }
    }
  }
  for (const t of parsed) {
    if (t.terms.t001.length > 0) {
      lines.push(`${t.path} has ${t.terms.t001.length} T001 findings; run check`);
    }
  }
  const ids = ordered.map((m) => m.entry.id);
  return success(
    lines,
    includeUses
      ? {
          action: "find",
          ids,
          uses: ordered.flatMap((m) => usesByKey.get(`${m.thesaurus}\0${m.entry.id}`) ?? []),
        }
      : { action: "find", ids },
  );
}

function labelFirstMatched(entries: readonly MatchedEntry[], query: string): MatchedEntry[] {
  const needle = query.toLowerCase();
  const isExact = (m: MatchedEntry): boolean => normalise(m.entry.label).toLowerCase() === needle;
  const byId = (a: MatchedEntry, b: MatchedEntry): number => compareUtf16(a.entry.id, b.entry.id);
  return [
    ...entries.filter(isExact).toSorted(byId),
    ...entries.filter((m) => !isExact(m)).toSorted(byId),
  ];
}

/** True when every condition of specs/terms-tool.md#find that is present holds for an entry. */
function matches(
  entry: Entry,
  args: Args,
  query: string | undefined,
  group: string | undefined,
): boolean {
  if (query !== undefined && !searched(entry, query.toLowerCase())) return false;
  if (args.status !== undefined && entry.status !== args.status) return false;
  if (args.key !== undefined && entry.key !== args.key) return false;
  if (group !== undefined && normalise(entry.group) !== group) return false;
  if (args.owner !== undefined && entry.owner !== args.owner) return false;
  return true;
}

/** `<search>`: the present parts joined by `, `, in the order of specs/terms-tool.md#find. */
function searchText(args: Args, query: string | undefined, group: string | undefined): string {
  const parts: string[] = [];
  if (query !== undefined) parts.push(quote(query));
  if (args.status !== undefined) parts.push(`status ${args.status}`);
  if (args.key !== undefined) parts.push(`key ${args.key}`);
  if (group !== undefined) parts.push(`group ${quote(group)}`);
  if (args.owner !== undefined) parts.push(`owner ${args.owner}`);
  return parts.join(", ");
}

/** True when `<query>`, lower-cased, is a substring of one of an entry's texts (specs/terms-tool.md#find). */
function searched(entry: Entry, needle: string): boolean {
  return searchTexts(entry).some((text) => text.includes(needle));
}

/** The texts an entry is searched by: id, label, meaning, reject and form phrases (specs/terms-tool.md#find). */
function searchTexts(entry: Entry): string[] {
  return [entry.id, entry.label, entry.meaning, ...entry.reject, ...entry.forms].map((item) =>
    normalise(item).toLowerCase(),
  );
}

/** The lines of one matching entry: its header, then its indented details (specs/terms-tool.md#find). */
function entryLines(
  entry: Entry,
  terms: TermsFile,
  byId: ReadonlyMap<string, Entry>,
  uses?: readonly EntryUse[],
  thesaurus?: string,
): string[] {
  const reference = (id: string): string => {
    const target = byId.get(id);
    return target === undefined ? `${id} (not an entry)` : `${id} ${quote(target.label)}`;
  };
  const suffix = thesaurus === undefined ? "" : ` · thesaurus ${thesaurus}`;
  const lines = [
    `${entry.id} ${quote(entry.label)} · ${entry.status} · ${entry.key} · ${entry.group} · owner ${entry.owner}${suffix}`,
    `  meaning: ${entry.meaning}`,
  ];
  if (entry.reject.length > 0) {
    lines.push(`  reject: ${entry.reject.map((phrase) => quote(phrase)).join(", ")}`);
  }
  if (entry.forms.length > 0) {
    lines.push(`  forms: ${entry.forms.map((phrase) => quote(phrase)).join(", ")}`);
  }
  const related = distinguishIds(entry, terms.entries);
  if (related.length > 0) {
    lines.push(`  distinguish: ${related.map((id) => reference(id)).join(", ")}`);
  }
  if (entry.replacedBy.length > 0) {
    lines.push(`  replacedBy: ${entry.replacedBy.map((id) => reference(id)).join(", ")}`);
  }
  if (entry.reason !== undefined) lines.push(`  reason: ${entry.reason}`);
  if (uses !== undefined) {
    if (uses.length === 0) {
      lines.push("  uses: none");
    } else {
      lines.push(`  uses: ${uses.length}`);
      for (const u of uses) {
        const headingSuffix = u.heading === null ? "" : ` · ${quote(u.heading)}`;
        lines.push(
          `    ${u.path}:${u.line}:${u.column} ${u.kind} ${quote(u.text)}${headingSuffix}`,
        );
      }
    }
  }
  return lines;
}

/** The ids in the `distinguish` relation with an entry, in ascending order (specs/terms.md#entries). */
function distinguishIds(entry: Entry, records: readonly EntryRecord[]): string[] {
  const ids = new Set<string>(entry.distinguish);
  for (const record of records) {
    if (record.entry.distinguish.includes(entry.id)) ids.add(record.entry.id);
  }
  return [...ids].toSorted(compareUtf16);
}

// --- check (specs/terms-tool.md#check) ---------------------------------------------------

function checkPathsMulti(
  discovered: readonly DiscoveredTerms[],
  documents: ReadonlyMap<string, string>,
  onlyThesaurus?: string,
): TermsOutcome {
  const parsed = discovered.map((d) => ({
    name: d.name,
    path: d.path,
    terms: parseTermsFile(d.bytes, d.path),
  }));
  const scopes = computeScopes(
    parsed.map((t) => ({ name: t.name, settings: t.terms.settings })),
    documents.keys(),
  );
  const checked =
    onlyThesaurus === undefined ? parsed : parsed.filter((t) => t.name === onlyThesaurus);
  const rawFindings: ProseFinding[] = [];
  let termsCount = 0;
  for (const t of checked) {
    termsCount += t.terms.termsCount;
    const scope = scopes.get(t.name);
    const scopedDocs = new Map<string, string>();
    for (const [path, text] of documents) {
      if (scope?.has(path)) scopedDocs.set(path, text);
    }
    if (scopedDocs.size === 0) continue;
    const ws = analyseWorkspace(t.terms, scopedDocs);
    for (const doc of ws.documents.values()) {
      for (const f of proseFindings(ws, doc)) rawFindings.push(f);
    }
  }
  const sorted = rawFindings.toSorted(compareFindings);
  const header = `${sorted.length} findings · ${documents.size} documents · ${termsCount} entries`;
  const findings: FindingDetail[] = sorted.map((finding) => ({
    path: finding.path,
    line: finding.line,
    column: finding.column,
    code: finding.code,
    message: finding.message,
  }));
  const lines = [header, ...sorted.map((finding) => findingText(finding))];
  for (const t of checked) {
    if (t.terms.t001.length > 0) {
      lines.push(`${t.path} has ${t.terms.t001.length} T001 findings; run check`);
    }
  }
  return success(lines, { action: "check", findings });
}

function checkMulti(
  discovered: readonly DiscoveredTerms[],
  documents: ReadonlyMap<string, string>,
  externalOwners: ReadonlyMap<string, string>,
  changes?: readonly Change[],
  onlyNames?: ReadonlySet<string>,
): TermsOutcome {
  const result =
    changes === undefined
      ? {
          ...checkMultiWorkspace(discovered, documents, externalOwners, onlyNames),
          occurrences: undefined,
        }
      : {
          ...checkChangesMulti(discovered, documents, externalOwners, changes, onlyNames),
          candidates: undefined,
        };
  const header =
    changes === undefined
      ? `${result.findings.length} findings · ${documents.size} documents · ${result.termsCount} entries`
      : `${result.findings.length} findings introduced · ${changes.length} changes · ${documents.size} documents · ${result.termsCount} entries`;
  const findings: FindingDetail[] = result.findings.map((finding) => ({
    path: finding.path,
    line: finding.line,
    column: finding.column,
    code: finding.code,
    message: finding.message,
  }));
  const lines = [header, ...result.findings.map((finding) => findingText(finding))];
  if (result.occurrences === undefined) {
    const candidates = result.candidates;
    if (candidates !== undefined && candidates.length > 0) {
      lines.push(
        "",
        `${candidates.length} unregistered code spans in 2 or more documents (advisory):`,
      );
      for (const candidate of candidates) {
        lines.push(
          `  ${quote(candidate.text)} (${candidate.paths.length} documents: ${candidate.paths.join(", ")})`,
        );
      }
      return success(lines, { action: "check", findings, candidates });
    }
    return success(lines, { action: "check", findings });
  }
  if (result.occurrences.length > 0) {
    lines.push(
      "",
      `${result.occurrences.length} label occurrences in changed lines; confirm each means its entry:`,
    );
    let previousHeader: string | undefined;
    for (const occurrence of result.occurrences) {
      const groupHeader = `${occurrence.id}\0${occurrence.label}\0${occurrence.meaning}`;
      if (groupHeader !== previousHeader) {
        lines.push(`${occurrence.id} ${quote(occurrence.label)}: ${occurrence.meaning}`);
        previousHeader = groupHeader;
      }
      lines.push(
        `  ${occurrence.path}:${occurrence.line}:${occurrence.column} ${quote(occurrence.text)}`,
      );
    }
  }
  return success(lines, {
    action: "check",
    findings,
    occurrences: result.occurrences.map(({ id, path, line, column, text }) => ({
      id,
      path,
      line,
      column,
      text,
    })),
  });
}

// --- operations (specs/terms-tool.md#operations) ----------------------------------------------

/** The operation parameters of a validated call (specs/terms.md#operations). */
function toOperation(args: Args): OperationParams {
  switch (args.action) {
    case "add":
      return {
        op: "add",
        id: need(args.id),
        label: need(args.label),
        meaning: need(args.meaning),
        owner: need(args.owner),
        group: need(args.group),
        key: need(args.key),
        reject: args.reject,
        distinguish: args.distinguish,
        forms: args.forms,
      };
    case "update":
      return {
        op: "update",
        id: need(args.id),
        status: args.status,
        key: args.key,
        meaning: args.meaning,
        addReject: args.addReject,
        removeReject: args.removeReject,
        addDistinguish: args.addDistinguish,
        removeDistinguish: args.removeDistinguish,
      };
    case "rename":
      return { op: "rename", id: need(args.id), label: need(args.label), forms: args.forms };
    case "merge":
      return { op: "merge", id: need(args.id), into: need(args.into)[0] ?? "" };
    case "split":
      return { op: "split", id: need(args.id), into: need(args.into) };
    case "deprecate":
      return {
        op: "deprecate",
        id: need(args.id),
        reason: need(args.reason),
        replacedBy: args.replacedBy,
      };
    case "reown":
      return { op: "reown", id: need(args.id), owner: need(args.owner) };
    case "import":
      return { op: "import", path: need(args.path) };
    case "find":
    case "check":
      throw new Error("find and check are not operations");
  }
}

async function operateMulti(
  args: Args,
  action: OperationAction,
  root: string,
  discovered: readonly DiscoveredTerms[],
  documents: ReadonlyMap<string, string>,
  dependencies: TermsDependencies,
): Promise<TermsOutcome> {
  const target = resolveOperationTarget(args, discovered, documents);
  if ("error" in target) return failure(target.error);
  const targetPath = termsFilePath(target.name);
  const existing = discovered.find((d) => d.name === target.name);

  if (action === "update" && args.id === undefined) {
    const res = updateScopeSettings({
      termsBytes: existing?.bytes,
      filePath: targetPath,
      include: args.include,
      exclude: args.exclude,
    });
    if (!res.ok) return failure(res.refusal);
    await writeTermsFileAt(dependencies.io, root, targetPath, res.text);
    return success([`Updated settings · ${targetPath} written`, "No occurrences to edit."], {
      action: "update",
      edits: [],
    });
  }

  const settingsOverride =
    args.include === undefined && args.exclude === undefined
      ? undefined
      : {
          ...(args.include === undefined ? {} : { include: args.include }),
          ...(args.exclude === undefined ? {} : { exclude: args.exclude }),
        };
  const scope = computeTargetScope(target.name, discovered, documents, settingsOverride);

  const date = dependencies.today();
  const result = runOperation({
    termsBytes: existing?.bytes,
    filePath: targetPath,
    documents,
    scope,
    settings: settingsOverride,
    date,
    op: toOperation(args),
  });
  if (!result.ok) return failure(result.refusal);
  await writeTermsFileAt(dependencies.io, root, targetPath, result.text);

  const lines = [
    `${summaryLine(args, result.summary)} · ${targetPath} written`,
    ...editLines(result.edits),
  ];
  const edits = result.edits.map((edit) => editDetail(edit));
  if (result.summary.op !== "import") return success(lines, { action, edits });
  lines.push(...candidateLines(result.candidates));
  return success(lines, {
    action,
    edits,
    candidates: result.candidates.map((candidate) => ({ id: candidate.id, text: candidate.item })),
    localIds: result.summary.localIds,
  });
}

function resolveOperationTarget(
  args: Args,
  discovered: readonly DiscoveredTerms[],
  documents: ReadonlyMap<string, string>,
): { readonly name: string } | { readonly error: string } {
  if (args.thesaurus !== undefined) return { name: args.thesaurus };
  if (args.action === "add" || args.action === "import") {
    const path = args.action === "add" ? need(args.owner) : need(args.path);
    if (args.action === "add" && isExternalOwner(path)) return { name: "default" };
    if (discovered.length === 0) return { name: "default" };
    const parsed = discovered.map((d) => ({
      name: d.name,
      settings: parseTermsFile(d.bytes, d.path).settings,
    }));
    const scopes = computeScopes(parsed, new Set([...documents.keys(), path]));
    const matching = parsed.filter((t) => scopes.get(t.name)?.has(path)).map((t) => t.name);
    if (matching.length > 1) {
      const field = args.action === "add" ? "owner" : "path";
      return {
        error: `${field} ${path} matches multiple thesauri (${matching.join(", ")}); pass thesaurus`,
      };
    }
    return { name: matching[0] ?? "default" };
  }
  if (args.id !== undefined) {
    const id = args.id;
    const matching = discovered
      .filter((d) => parseTermsFile(d.bytes, d.path).existingIds.has(id))
      .map((d) => d.name);
    if (matching.length > 1) {
      return {
        error: `id ${id} exists in multiple thesauri (${matching.join(", ")}); pass thesaurus`,
      };
    }
    if (matching.length === 1) return { name: matching[0] ?? "default" };
    if (discovered.length > 1) return { error: `no entry ${id} in any thesaurus` };
    return { name: discovered[0]?.name ?? "default" };
  }
  if (discovered.every((d) => d.name === "default")) {
    return { name: "default" };
  }
  return { error: "action update requires thesaurus when multiple thesauri exist" };
}

function computeTargetScope(
  targetName: string,
  discovered: readonly DiscoveredTerms[],
  documents: ReadonlyMap<string, string>,
  settingsOverride?: { readonly include?: readonly string[]; readonly exclude?: readonly string[] },
): ReadonlySet<string> | undefined {
  const entries = discovered.map((d) => ({
    name: d.name,
    settings: parseTermsFile(d.bytes, d.path).settings,
  }));
  const idx = entries.findIndex((t) => t.name === targetName);
  if (idx >= 0) {
    const current = entries[idx];
    if (current !== undefined && settingsOverride !== undefined) {
      entries[idx] = { name: current.name, settings: { ...current.settings, ...settingsOverride } };
    }
  } else {
    entries.push({ name: targetName, settings: settingsOverride ?? {} });
  }
  return computeScopes(entries, documents.keys()).get(targetName);
}

async function gatherExternalOwnersMulti(
  thesauri: readonly DiscoveredTerms[],
  root: string,
  io: WorkspaceAccess,
): Promise<ReadonlyMap<string, string>> {
  const paths = new Set<string>();
  for (const t of thesauri) {
    for (const { entry } of parseTermsFile(t.bytes, t.path).entries) {
      if (entry.status === "active" && isExternalOwner(entry.owner)) paths.add(entry.owner);
    }
  }
  const owners = new Map<string, string>();
  for (const path of paths) {
    const text = await io.externalOwner(root, path);
    if (text !== undefined) owners.set(path, text);
  }
  return owners;
}

function editDetail(edit: Edit): EditDetail {
  return {
    path: edit.path,
    line: edit.line,
    column: edit.column,
    old: edit.old,
    new: edit.new,
  };
}

/** The summary line of an operation (specs/terms-tool.md#operations). */
function summaryLine(args: Args, summary: OperationSummary): string {
  switch (summary.op) {
    case "add":
      return `Added ${need(args.id)} ${quote(normalise(need(args.label)))}`;
    case "update":
      return `Updated ${need(args.id)}`;
    case "rename":
      return `Renamed ${need(args.id)} ${quote(summaryOld(summary))} → ${quote(normalise(need(args.label)))}`;
    case "merge":
      return `Merged ${need(args.id)} into ${need(args.into)[0] ?? ""}`;
    case "split":
      return `Split ${need(args.id)} into ${need(args.into).join(", ")}`;
    case "deprecate": {
      const replacements = args.replacedBy ?? [];
      const arrow = replacements.length > 0 ? ` → ${replacements.join(", ")}` : "";
      return `Deprecated ${need(args.id)} (${need(args.reason)})${arrow}`;
    }
    case "reown":
      return `Moved the owner of ${need(args.id)} from ${summaryOld(summary)} to ${need(args.owner)}`;
    case "import": {
      const locals =
        summary.localIds.length === 0 ? "" : `; key local: ${summary.localIds.join(", ")}`;
      return `Imported ${summary.imported} entries from ${need(args.path)}${locals}`;
    }
  }
}

/** The old label or owner a summary carries; the operation gives one per its kind. */
function summaryOld(summary: OperationSummary): string {
  if (summary.op === "rename") return summary.oldLabel;
  if (summary.op === "reown") return summary.oldOwner;
  throw new Error("the summary carries no old value");
}

/** The edit list block (specs/terms-tool.md#operations). */
function editLines(edits: readonly Edit[]): string[] {
  if (edits.length === 0) return ["No occurrences to edit."];
  return [
    `${edits.length} occurrences to edit with your edit tool; no document was changed:`,
    ...edits.map((edit) => {
      const suggestion = edit.new === null ? "no suggestion, rewrite by hand" : quote(edit.new);
      return `${edit.path}:${edit.line}:${edit.column} ${quote(edit.old)} → ${suggestion}`;
    }),
  ];
}

/** The reject candidate block of an import, absent when there is none (specs/terms-tool.md#operations). */
function candidateLines(candidates: readonly RejectCandidate[]): string[] {
  if (candidates.length === 0) return [];
  return [
    `${candidates.length} reject candidates; use update with addReject for specific phrases and drop ordinary words:`,
    ...candidates.map((candidate) => `${candidate.id}: ${quote(candidate.item)}`),
  ];
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** The local calendar date of a point in time, `YYYY-MM-DD` (specs/terms-tool.md#workspace-access). */
export function localDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** The `Terms` tool definition (specs/terms-tool.md#package-and-registration), over the given workspace access. */
export function createTermsTool(
  io: WorkspaceAccess,
  today: () => string = () => localDate(new Date()),
): ToolDefinition<typeof TermsSchema, TermsDetails | undefined> {
  return {
    name: "Terms",
    label: "Terms",
    description: TERMS_DESCRIPTION,
    promptSnippet: TERMS_PROMPT_SNIPPET,
    parameters: TermsSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return toToolResult(await runTerms(params, { cwd: ctx.cwd, io, today, signal }));
    },
  };
}
