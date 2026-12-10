// Run with:  npm test
// Every module in tests/lib/shared-modules.json is vendored into the Android
// app, so it must stay PURE: no Next.js, Node, React DOM, server-only or
// Supabase imports, no packages beyond the allowlist, and every relative
// import must itself be a listed shared module.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "shared-modules.json"), "utf8")) as {
  modules: string[];
};

/** Packages a shared module may import. Empty today: all shared modules are dependency-free. */
const ALLOWED_PACKAGES = new Set<string>([]);

const FORBIDDEN = [/^next(\/|$)/, /^node:/, /^react-dom(\/|$)/, /^server-only$/, /(^|\/)lib\/supabase(\/|$)/, /^@supabase\//];
const NODE_BUILTINS = new Set(["fs", "path", "crypto", "os", "child_process", "stream", "http", "https", "url", "util", "buffer"]);

function toPosix(p: string) {
  return p.split(sep).join("/");
}

function importsOf(src: string): string[] {
  const out: string[] = [];
  const re = /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gm;
  for (const m of src.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return out;
}

/** Resolves an import to a repo-relative posix path (with extension), or null for a package. */
function resolveLocal(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith(".")) base = toPosix(normalize(join(dirname(fromFile), spec)));
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
    if (/\.(ts|tsx)$/.test(candidate) && existsSync(join(ROOT, candidate))) return candidate;
  }
  return base;
}

test("manifest has no duplicates and every module exists", () => {
  assert.ok(manifest.modules.length >= 15);
  assert.equal(new Set(manifest.modules).size, manifest.modules.length, "duplicate entries");
  for (const m of manifest.modules) assert.ok(existsSync(join(ROOT, m)), `missing shared module: ${m}`);
});

test("shared modules are only under lib/ or types/", () => {
  for (const m of manifest.modules) assert.match(m, /^(lib|types)\/.+\.ts$/, m);
});

test("every shared module is pure", () => {
  const listed = new Set(manifest.modules);
  for (const m of manifest.modules) {
    const src = readFileSync(join(ROOT, m), "utf8");
    for (const spec of importsOf(src)) {
      for (const bad of FORBIDDEN) assert.doesNotMatch(spec, bad, `${m} imports forbidden "${spec}"`);
      assert.ok(!NODE_BUILTINS.has(spec), `${m} imports Node built-in "${spec}"`);
      const local = resolveLocal(m, spec);
      if (local === null) {
        assert.ok(ALLOWED_PACKAGES.has(spec), `${m} imports package "${spec}" that is not on the allowlist`);
      } else {
        assert.ok(listed.has(local), `${m} imports "${spec}" (${local}), which is not a listed shared module`);
      }
    }
  }
});

test("shared modules do not touch process, window or document", () => {
  for (const m of manifest.modules) {
    const src = readFileSync(join(ROOT, m), "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(src, /\bprocess\.env\b/, `${m} reads process.env`);
    assert.doesNotMatch(src, /\b(window|document|localStorage)\./, `${m} touches the DOM`);
  }
});

test("the purity scan sees imports (self-check)", () => {
  const sample = `import { a } from "./x.ts";\nimport type {\n  B,\n} from "../y.ts";\nexport { c } from "next/server";\nimport "node:fs";\nconst d = import("react-dom");\n`;
  assert.deepEqual(importsOf(sample), ["./x.ts", "../y.ts", "next/server", "node:fs", "react-dom"]);
  assert.equal(relative(ROOT, ROOT), "");
});
