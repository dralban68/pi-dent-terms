import assert from "node:assert/strict";
import test from "node:test";

import { computeScopes, matchGlob, scopeOverlaps } from "../lib/scope.ts";
import { isValidGlob, thesaurusNameOfPath, writeTermsFile } from "../lib/terms-file.ts";

// specs/terms.md#root
test("2.2 glob: matchGlob handles segments, wildcards, line terminators, and metacharacters", () => {
  assert.equal(matchGlob("**", "a/b\nc.md"), true);
  assert.equal(matchGlob("docs/**", "docs/a.md"), true);
  assert.equal(matchGlob("docs/**", "docs/sub/a.md"), true);
  assert.equal(matchGlob("docs/**/*.md", "docs/a.md"), true);
  assert.equal(matchGlob("docs/**/*.md", "docs/sub/a.md"), true);
  assert.equal(matchGlob("foo**/bar.md", "foobar.md"), false);
  assert.equal(matchGlob("foo**/bar.md", "fooX/bar.md"), true);
  assert.equal(matchGlob("foo**/bar.md", "foo/bar.md"), true);
  assert.equal(matchGlob("docs/*.md", "docs/a.md"), true);
  assert.equal(matchGlob("docs/*.md", "docs/sub/a.md"), false);
  assert.equal(matchGlob("docs/a?.md", "docs/ab.md"), true);
  assert.equal(matchGlob("docs/a?.md", "docs/a/b.md"), false);
  assert.equal(matchGlob("docs/[v1].md", "docs/[v1].md"), true);
  assert.equal(matchGlob("docs/[v1].md", "docs/v.md"), false);
});

// specs/terms.md#location-and-syntax and specs/terms.md#root
test("2.1 & 2.2: thesaurusNameOfPath and isValidGlob", () => {
  assert.equal(thesaurusNameOfPath(".pi/pi-dent/terms.yaml"), "default");
  assert.equal(thesaurusNameOfPath(".pi/pi-dent/terms.api.yaml"), "api");
  assert.equal(thesaurusNameOfPath(".pi/pi-dent/terms.api-v2.yaml"), "api-v2");
  assert.equal(thesaurusNameOfPath(".pi/pi-dent/terms.default.yaml"), undefined);
  assert.equal(thesaurusNameOfPath(".pi/pi-dent/terms.BAD.yaml"), undefined);

  assert.equal(isValidGlob("docs/**/*.md"), true);
  assert.equal(isValidGlob(""), false);
  assert.equal(isValidGlob(" docs/*.md"), false);
  assert.equal(isValidGlob("/docs/*.md"), false);
  assert.equal(isValidGlob("../docs/*.md"), false);
  assert.equal(isValidGlob("docs/a\u0000b.md"), false);
});

// specs/terms.md#root and specs/terms.md#file-checks
test("2.2 & 5.2: computeScopes and scopeOverlaps", () => {
  const docs = ["README.md", "docs/a.md", "docs/api/b.md", "docs/api/c.md"];
  const scopes = computeScopes(
    [
      { name: "default", settings: { exclude: ["README.md"] } },
      { name: "api", settings: { include: ["docs/api/**"], exclude: ["docs/api/c.md"] } },
      { name: "empty", settings: {} },
    ],
    docs,
  );
  assert.deepEqual([...(scopes.get("default") ?? [])], ["docs/a.md", "docs/api/c.md"]);
  assert.deepEqual([...(scopes.get("api") ?? [])], ["docs/api/b.md"]);
  assert.deepEqual([...(scopes.get("empty") ?? [])], []);
  assert.equal(scopeOverlaps(scopes).size, 0);

  // Explicit include: [] on default matches nothing
  const emptyDefault = computeScopes([{ name: "default", settings: { include: [] } }], docs);
  assert.deepEqual([...(emptyDefault.get("default") ?? [])], []);
});

// specs/terms.md#canonical-form
test("2.5 canonical form: include: [] written only on default", () => {
  const model = { settings: { include: [] as string[] }, entries: [] };
  assert.equal(writeTermsFile(model, true), "settings:\n  include: []\nterms: []\n");
  assert.equal(writeTermsFile(model, false), "terms: []\n");
});
