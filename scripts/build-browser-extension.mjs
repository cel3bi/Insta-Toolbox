// Builds the Insta Toolbox Chrome extension (5.0): the Watch background
// worker, the dashboard, and the same toolbox the userscript ships, running
// as the content script through a Tampermonkey-compatible storage layer.
//
//   node scripts/build-browser-extension.mjs          build dist/browser-extension and the zip
//   node scripts/build-browser-extension.mjs --check  validate sources and the bundle only
//
// The older 4.3.1 extension in extension/ keeps its own build and gates.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { bundleLocalModules } from './lib/bundle-local-modules.mjs';
import { storedZip } from './lib/stored-zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'browser-extension');
const output = path.join(root, 'dist', 'browser-extension');
const checkOnly = process.argv.includes('--check');

export const STATIC_FILES = Object.freeze([
  'dashboard.html', 'dashboard.css', 'dashboard.js', 'dashboard-model.js', 'offscreen.html', 'offscreen.js',
  'query-learner.js', 'page-relay.js', 'gm-shim.js',
]);
export const ICON_FILES = Object.freeze(['icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png']);
// The exact file set of the release ZIP, shared with the release verifier.
export const BROWSER_EXTENSION_ARCHIVE = 'insta-toolbox-extension.zip';
export const browserExtensionArchiveEntries = Object.freeze([
  'manifest.json', 'service-worker.js', 'toolbox.js', ...STATIC_FILES,
  ...ICON_FILES.map((file) => `icons/${file}`), 'LICENSE', 'THIRD_PARTY_NOTICES.md',
].sort());
// The public key in the manifest fixes the extension's ID, so the desktop
// mirror can trust it by name. The ID is derived from the key.
export const EXTENSION_ID = 'finkfnpkhbghbbngmlljfiealdfjalgo';
export function extensionIdFromKey(key) {
  const digest = createHash('sha256').update(Buffer.from(String(key || ''), 'base64')).digest('hex').slice(0, 32);
  return [...digest].map((char) => String.fromCharCode(97 + parseInt(char, 16))).join('');
}

export const ALLOWED_PERMISSIONS = Object.freeze(['alarms', 'declarativeNetRequestWithHostAccess', 'notifications', 'offscreen', 'storage', 'unlimitedStorage']);
export const FORBIDDEN_PERMISSIONS = Object.freeze(['cookies', 'webRequest', 'webRequestBlocking', 'debugger', 'scripting', 'history', 'tabs', 'management']);
export const OPTIONAL_PERMISSIONS = Object.freeze(['background', 'nativeMessaging']);

async function moduleSources() {
  const files = {};
  for (const directory of ['browser-extension', 'extension/watch']) {
    for (const name of await readdir(path.join(root, directory))) {
      if (name.endsWith('.js')) files[`${directory}/${name}`] = await readFile(path.join(root, directory, name), 'utf8');
    }
  }
  return files;
}

export async function validateManifest(manifest) {
  const problems = [];
  if (manifest.manifest_version !== 3) problems.push('must be Manifest V3');
  if (!manifest.key || extensionIdFromKey(manifest.key) !== EXTENSION_ID) problems.push(`the manifest key must give the extension ID ${EXTENSION_ID}`);
  const permissions = manifest.permissions || [];
  for (const permission of permissions) {
    if (!ALLOWED_PERMISSIONS.includes(permission)) problems.push(`unexpected permission ${permission}`);
  }
  for (const permission of [...permissions, ...(manifest.optional_permissions || [])]) {
    if (FORBIDDEN_PERMISSIONS.includes(permission)) problems.push(`forbidden permission ${permission}`);
  }
  if (permissions.includes('nativeMessaging')) problems.push('nativeMessaging must stay optional (asked for only when the desktop mirror is turned on)');
  if (JSON.stringify(manifest.optional_permissions || []) !== JSON.stringify(OPTIONAL_PERMISSIONS)) problems.push('only "background" and "nativeMessaging" may be optional');
  if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(['https://www.instagram.com/*'])) problems.push('host access must be www.instagram.com only');
  for (const host of manifest.optional_host_permissions || []) {
    if (!['https://*.cdninstagram.com/*', 'https://*.fbcdn.net/*'].includes(host)) problems.push(`unexpected optional host ${host}`);
  }
  const scripts = manifest.content_scripts || [];
  const main = scripts.find((entry) => entry.world === 'MAIN');
  if (JSON.stringify(main?.js) !== JSON.stringify(['query-learner.js'])) problems.push('only query-learner.js may run in the page world');
  for (const entry of scripts) {
    if (JSON.stringify(entry.matches) !== JSON.stringify(['https://www.instagram.com/*'])) problems.push('content scripts run only on www.instagram.com');
  }
  if (manifest.background?.service_worker !== 'service-worker.js') problems.push('worker must be service-worker.js');
  if (manifest.web_accessible_resources?.length) problems.push('no web-accessible resources');
  return problems;
}

export function scanSources(files) {
  const problems = [];
  for (const [name, text] of Object.entries(files)) {
    if (/chrome\.cookies|document\.cookie/.test(text)) problems.push(`${name} touches browser cookie storage`);
    if (/\beval\s*\(|new Function\s*\(/.test(text)) problems.push(`${name} evaluates strings as code`);
    if (/https?:\/\/(?!www\.instagram\.com|github\.com\/(?:celubos|cel3bi)|api\.github\.com)/.test(text.replace(/\/\/.*$/gm, ''))
      && !/dashboard|offscreen/.test(name)) {
      const hosts = [...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((match) => match[1])
        .filter((host) => !['www.instagram.com', 'github.com', 'api.github.com', 'www.w3.org'].includes(host));
      if (hosts.length) problems.push(`${name} names other hosts: ${[...new Set(hosts)].join(', ')}`);
    }
  }
  const learner = files['browser-extension/query-learner.js'] || '';
  if (/\b(?:fb_dtsg|lsd|csrf)\b/.test(learner.replace(/\/\/.*$/gm, ''))) problems.push('query-learner.js must not read page tokens');
  const host = files['browser-extension/watch-host.js'] || '';
  if (!host.includes('initiatorDomains: [extensionId]')) problems.push('the header rule must be limited to this extension\'s own requests');
  return problems;
}

export function toolboxContentScript(userscript) {
  const start = userscript.indexOf('// ==/UserScript==');
  if (start < 0) throw new Error('The userscript has no metadata block.');
  const body = userscript.slice(start + '// ==/UserScript=='.length);
  return `// Generated by scripts/build-browser-extension.mjs from userscripts/insta-toolbox.user.js. Do not edit.\n`
    + `globalThis.__instaToolboxBoot?.(() => {\n${body}\n});\n`;
}

async function build() {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  const files = await moduleSources();
  for (const file of STATIC_FILES) {
    files[`browser-extension/${file}`] = await readFile(path.join(source, file), 'utf8');
  }
  const problems = [...await validateManifest(manifest), ...scanSources(files)];
  if (problems.length) throw new Error(`Browser extension checks failed:\n- ${problems.join('\n- ')}`);
  const worker = `// Generated by scripts/build-browser-extension.mjs. Do not edit.\n'use strict';\n${bundleLocalModules(files, ['browser-extension/service-worker.js'])}\n`;
  const userscript = await readFile(path.join(root, 'userscripts', 'insta-toolbox.user.js'), 'utf8');
  const toolbox = toolboxContentScript(userscript);
  const entries = [
    { name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` },
    { name: 'service-worker.js', data: worker },
    { name: 'toolbox.js', data: toolbox },
    ...STATIC_FILES.map((file) => ({ name: file, data: files[`browser-extension/${file}`] })),
    ...await Promise.all(ICON_FILES.map(async (file) => ({ name: `icons/${file}`, data: await readFile(path.join(root, 'extension', 'icons', file)) }))),
    { name: 'LICENSE', data: await readFile(path.join(root, 'LICENSE')) },
    { name: 'THIRD_PARTY_NOTICES.md', data: await readFile(path.join(root, 'THIRD_PARTY_NOTICES.md')) },
  ];
  if (checkOnly) {
    console.log(`Browser extension ${pkg.version}: ${entries.length} files validated.`);
    return;
  }
  await rm(output, { recursive: true, force: true });
  for (const entry of entries) {
    const target = path.join(output, ...entry.name.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, entry.data);
  }
  const zipName = BROWSER_EXTENSION_ARCHIVE;
  if (JSON.stringify(entries.map((entry) => entry.name).sort()) !== JSON.stringify(browserExtensionArchiveEntries)) {
    throw new Error('The extension ZIP file set changed; update browserExtensionArchiveEntries.');
  }
  await writeFile(path.join(root, 'dist', zipName), storedZip(entries));
  console.log(`Built dist/browser-extension (${entries.length} files) and dist/${zipName}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build();
}
