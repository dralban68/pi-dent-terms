/**
 * Document scoping for multiple thesauri (specs/terms.md#root and specs/terms.md#file-checks):
 * glob matching, per-thesaurus scope computation, and overlap detection.
 */

import type { Settings } from "./terms-file.ts";
import { compareUtf16 } from "./text.ts";

const REGEX_META = /[.*+?^${}()|[\]\\]/g;

/** Compiles a workspace-relative glob pattern to a regular expression (specs/terms.md#root). */
function compileGlob(pattern: string): RegExp {
  if (pattern === "**") return /^[\s\S]*$/u;
  let re = "^";
  let i = 0;
  while (i < pattern.length) {
    if ((i === 0 || pattern[i - 1] === "/") && pattern.startsWith("**/", i)) {
      re += "(?:[\\s\\S]+/)?";
      i += 3;
    } else if (i + 3 === pattern.length && pattern.startsWith("/**", i)) {
      re += "(?:/[\\s\\S]*)?";
      i += 3;
    } else if (pattern.startsWith("**", i)) {
      re += "[\\s\\S]*";
      i += 2;
    } else if (pattern[i] === "*") {
      re += "[^/]*";
      i += 1;
    } else if (pattern[i] === "?") {
      re += "[^/]";
      i += 1;
    } else {
      re += (pattern[i] ?? "").replace(REGEX_META, "\\$&");
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re, "u");
}

/** True when `path` matches `pattern` (specs/terms.md#root). */
export function matchGlob(pattern: string, path: string): boolean {
  return compileGlob(pattern).test(path);
}

function matchesAny(patterns: readonly string[] | undefined, path: string): boolean {
  if (patterns === undefined || patterns.length === 0) return false;
  return patterns.some((pattern) => matchGlob(pattern, path));
}

/**
 * Computes the document scope $S_T$ of each thesaurus (specs/terms.md#root), keyed by thesaurus name.
 */
export function computeScopes(
  thesauri: readonly { readonly name: string; readonly settings: Settings }[],
  documentPaths: Iterable<string>,
): Map<string, Set<string>> {
  const allDocs = [...documentPaths].toSorted(compareUtf16);
  const scopes = new Map<string, Set<string>>();
  const namedClaimed = new Set<string>();

  for (const t of thesauri) {
    if (t.name === "default") continue;
    const scope = new Set<string>();
    for (const doc of allDocs) {
      if (matchesAny(t.settings.include, doc) && !matchesAny(t.settings.exclude, doc)) {
        scope.add(doc);
        namedClaimed.add(doc);
      }
    }
    scopes.set(t.name, scope);
  }

  for (const t of thesauri) {
    if (t.name !== "default") continue;
    const scope = new Set<string>();
    const hasInclude = t.settings.include !== undefined;
    for (const doc of allDocs) {
      const included = hasInclude ? matchesAny(t.settings.include, doc) : !namedClaimed.has(doc);
      if (included && !matchesAny(t.settings.exclude, doc)) {
        scope.add(doc);
      }
    }
    scopes.set(t.name, scope);
  }

  return scopes;
}

export interface ScopeOverlap {
  readonly other: string;
  readonly paths: readonly string[];
}

/**
 * Overlaps between thesaurus scopes (specs/terms.md#file-checks, T007), keyed by thesaurus name.
 */
export function scopeOverlaps(
  scopes: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, ScopeOverlap[]> {
  const names = [...scopes.keys()].toSorted((a, b) =>
    a === "default" ? -1 : b === "default" ? 1 : compareUtf16(a, b),
  );
  const out = new Map<string, ScopeOverlap[]>();
  for (const name of names) {
    const mine = scopes.get(name);
    if (mine === undefined) continue;
    const overlaps: ScopeOverlap[] = [];
    for (const other of names) {
      if (other === name) continue;
      const theirs = scopes.get(other);
      if (theirs === undefined) continue;
      const shared: string[] = [];
      for (const path of mine) {
        if (theirs.has(path)) shared.push(path);
      }
      if (shared.length > 0) {
        shared.sort(compareUtf16);
        overlaps.push({ other, paths: shared });
      }
    }
    if (overlaps.length > 0) out.set(name, overlaps);
  }
  return out;
}
