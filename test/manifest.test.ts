import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

/**
 * The package manifest and the clean-install rule of specs/terms-tool.md#package-and-registration:
 * the manifest registers exactly ./index.ts, every runtime import names a declared dependency or
 * peer, and the entry loads with only the declared dependencies installed.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  pi: { extensions: string[] };
};

// specs/terms-tool.md#package-and-registration
test("the manifest registers exactly ./index.ts", () => {
  assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
});

// specs/terms-tool.md#package-and-registration: the host installs the package with devDependencies
// omitted, so a runtime import of a development-only package cannot resolve on a clean install.
// Type-only imports are erased when Node loads the source and need no package.
test("every runtime import names a dependencies or peerDependencies package", () => {
  const declared = new Set([
    ...Object.keys(manifest.dependencies),
    ...Object.keys(manifest.peerDependencies),
  ]);
  const sources = [
    join(root, "index.ts"),
    ...readdirSync(join(root, "lib"))
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
      .toSorted()
      .map((name) => join(root, "lib", name)),
  ];
  for (const source of sources) {
    const text = readFileSync(source, "utf8");
    const valueText = text.replaceAll(/\b(?:import|export) type[\s\S]*?from\s*"[^"]*"\s*;/g, "");
    for (const [, specifier = ""] of valueText.matchAll(
      /(?:\bfrom\s+|\bimport\s*\(|\bimport\s+)"([^"]+)"/g,
    )) {
      const name = packageName(specifier);
      if (name === undefined) continue;
      assert.ok(
        declared.has(name),
        `${source}: "${specifier}" names ${name}, a neither dependencies nor peerDependencies package`,
      );
    }
  }
});

// specs/terms-tool.md#package-and-registration: the host supplies the peer packages itself, so the
// stage holds the published modules and links nothing but the declared dependencies; an import of
// a subpath the host does not resolve fails the load.
test("the entry module loads with only the declared dependencies installed", async (t) => {
  const stage = mkdtempSync(join(tmpdir(), "pi-dent-terms-manifest-"));
  t.after(() => rmSync(stage, { recursive: true, force: true }));

  cpSync(join(root, "package.json"), join(stage, "package.json"));
  cpSync(join(root, "index.ts"), join(stage, "index.ts"));
  cpSync(join(root, "lib"), join(stage, "lib"), { recursive: true });

  const stageModules = join(stage, "node_modules");
  mkdirSync(stageModules);
  for (const name of Object.keys(manifest.dependencies)) {
    const target = join(stageModules, name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(join(root, "node_modules", name), target, "dir");
  }

  const result = await discoverAndLoadExtensions([join(stage, "index.ts")], stage);
  assert.deepEqual(result.errors, []);
  assert.equal(result.extensions.length, 1);
});

/** The package a bare specifier belongs to; undefined for relative paths and node builtins. */
function packageName(specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("node:")) return undefined;
  const segments = specifier.split("/");
  const [first = "", second = ""] = segments;
  return specifier.startsWith("@") ? `${first}/${second}` : first;
}
