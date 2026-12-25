import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lockfile = await readFile(path.join(projectRoot, "pnpm-lock.yaml"), "utf8");
const workspaceConfig = await readFile(path.join(projectRoot, "pnpm-workspace.yaml"), "utf8");
const requireFromProject = createRequire(path.join(projectRoot, "package.json"));
const projectMetadata = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
assert.equal(projectMetadata.devDependencies.electron, "44.13.3");
assert.equal(requireFromProject("electron/package.json").version, "44.13.3");
const expectedVersions = ["1.1.21", "2.1.7", "5.0.12"];

for (const version of expectedVersions) {
  assert.match(
    lockfile,
    new RegExp(`^  brace-expansion@${version.replaceAll(".", "\\.")}:$`, "m"),
    `pnpm-lock.yaml must resolve brace-expansion ${version}`,
  );

  const packageRoot = path.join(
    projectRoot,
    "node_modules",
    ".pnpm",
    `brace-expansion@${version}`,
    "node_modules",
    "brace-expansion",
  );
  const packageMetadata = requireFromProject(path.join(packageRoot, "package.json"));
  const moduleExports = requireFromProject(packageRoot);
  const expand = typeof moduleExports === "function" ? moduleExports : moduleExports.expand;

  assert.equal(packageMetadata.version, version);
  assert.equal(typeof expand, "function", `${version} must expose an expansion function`);
  assert.deepEqual(
    expand("{ab,cd}{ef,gh}", { maxLength: 5 }),
    ["abef"],
    `${version} must enforce the aggregate expansion-length bound`,
  );

  const sourcePath =
    version.startsWith("5.")
      ? path.join(packageRoot, "dist", "commonjs", "index.js")
      : path.join(packageRoot, "index.js");
  const source = await readFile(sourcePath, "utf8");
  assert.match(source, /CVE-2026-14257/);
  assert.match(source, /EXPANSION_MAX_LENGTH/);
}

const patchedBuildDependencies = [
  {
    name: "http-cache-semantics",
    version: "4.3.0",
    override: '"http-cache-semantics@<4.3.0": 4.3.0',
  },
  {
    name: "undici",
    version: "6.29.1",
    override: '"undici@^6.0.0": 6.29.1',
  },
  {
    name: "undici",
    version: "7.30.1",
    override: '"undici@^7.0.0": 7.30.1',
  },
  {
    name: "fast-uri",
    version: "3.1.9",
    override: '"fast-uri@<3.1.9": 3.1.9',
  },
  {
    name: "js-yaml",
    version: "4.3.2",
    override: '"js-yaml@<4.3.2": 4.3.2',
  },
  {
    name: "@xmldom/xmldom",
    version: "0.8.15",
    override: '"@xmldom/xmldom@<0.8.15": 0.8.15',
  },
  {
    name: "semver",
    version: "7.8.6",
    override: '"semver@>=7.0.0 <7.8.6": 7.8.6',
  },
  {
    name: "minimatch",
    version: "11.0.22",
    override: '"minimatch@>=7.0.0 <11.0.8": 11.0.22',
  },
];

for (const dependency of patchedBuildDependencies) {
  const escapedVersion = dependency.version.replaceAll(".", "\\.");
  assert.match(
    lockfile,
    new RegExp(`^  '?${dependency.name}@${escapedVersion}'?:$`, "m"),
    `pnpm-lock.yaml must resolve ${dependency.name} ${dependency.version}`,
  );
  assert.ok(
    workspaceConfig.includes(dependency.override),
    `pnpm-workspace.yaml must retain the ${dependency.name} security override`,
  );

  const packageMetadata = requireFromProject(path.join(
    projectRoot,
    "node_modules",
    ".pnpm",
    `${dependency.name.replaceAll('/', '+')}@${dependency.version}`,
    "node_modules",
    dependency.name,
    "package.json",
  ));
  assert.equal(packageMetadata.version, dependency.version);
}

console.log(
  `Dependency verification passed: Electron 44.13.3; undici 6.29.1 and 7.30.1; brace-expansion ${expectedVersions.join(", ")} enforce the expansion bound; fast-uri 3.1.9, js-yaml 4.3.2, xmldom 0.8.15, semver 7.8.6, and minimatch 11.0.22 are patched.`,
);
