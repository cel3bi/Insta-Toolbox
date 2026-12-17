import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const metadata = JSON.parse(await read('package.json'));
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// From 5.0.0 the userscript and the desktop app are the active channels. The
// web package and the old Chrome extension stay on hold at 4.3.1, and the
// 4.3.1 desktop builds stay linked on their own release.
test('installation keeps the userscript and the app current and held packages pinned to 4.3.1', async () => {
  const heldVersion = '4.3.1';
  const held = [
    `Insta-Toolbox-Extension-${heldVersion}.zip`,
    `insta-toolbox-web-${heldVersion}.zip`,
  ];
  const olderDesktop = [
    `Insta-Toolbox-Setup-${heldVersion}.exe`,
    `Insta-Toolbox-${heldVersion}-universal.dmg`,
    `Insta-Toolbox-${heldVersion}-universal.zip`,
  ];
  for (const path of ['README.md', 'docs/INSTALLATION.md']) {
    const text = await read(path);
    for (const name of [...held, ...olderDesktop]) {
      assert.ok(text.includes(`releases/download/v${heldVersion}/${name}`), `${path}: ${name}`);
    }
    assert.ok(text.includes(`releases/download/v${heldVersion}/SHA256SUMS.txt`), `${path}: 4.3.1 checksums`);
    assert.ok(text.includes('releases/latest/download/insta-toolbox.user.js'));
    assert.ok(text.includes('The userscript and the desktop app are the active update channels'), `${path}: active channels`);
    assert.ok(!text.includes('Tampermonkey is the active update channel'), `${path}: old single-channel wording`);
    assert.ok(text.includes('](https://github.com/cel3bi/Insta-Toolbox/releases/latest)'), `${path}: app latest release link`);
    assert.ok(text.includes(`Insta-Toolbox-Setup-${metadata.version}.exe`), `${path}: current Windows app checksum example`);
    for (const name of [`Insta-Toolbox-Setup-${metadata.version}.exe`, `Insta-Toolbox-${metadata.version}-universal.dmg`]) {
      assert.ok(text.includes(`releases/download/v${metadata.version}/${name}`), `${path}: direct download of ${name}`);
    }
    assert.ok(!text.includes('Setup-<version>.exe'), `${path}: no placeholder file names in the download steps`);
    assert.ok(text.includes(`Insta-Toolbox-${metadata.version}-universal.dmg`), `${path}: current macOS app checksum example`);
    assert.ok(text.includes(`On hold after ${heldVersion}`));
    assert.ok(text.includes('Allow User Scripts'));
    assert.ok(text.includes(`acceptance/${metadata.version}.md`));
    assert.ok(text.includes(`compatibility/${metadata.version}.md`));
  }
});

test('the README table lists the app as active and the held packages at 4.3.1', async () => {
  const readme = await read('README.md');
  const latest = escape('https://github.com/cel3bi/Insta-Toolbox/releases/latest');
  const held = escape('https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/');
  assert.match(readme, new RegExp(`^\\| Tampermonkey \\| Active \\| \\[Install userscript\\]\\(${latest}/download/insta-toolbox\\.user\\.js\\) \\|$`, 'm'));
  const current = escape(`https://github.com/cel3bi/Insta-Toolbox/releases/download/v${metadata.version}/`);
  assert.match(readme, new RegExp(`^\\| Windows desktop app \\| Active from 5\\.0 \\| \\[[^\\]]+\\]\\(${current}Insta-Toolbox-Setup-${escape(metadata.version)}\\.exe\\) \\|$`, 'm'));
  assert.match(readme, new RegExp(`^\\| macOS desktop app \\| Active from 5\\.0 \\| \\[[^\\]]+\\]\\(${current}Insta-Toolbox-${escape(metadata.version)}-universal\\.dmg\\) \\|$`, 'm'));
  assert.match(readme, new RegExp(`^\\| Web/PWA \\| On hold after 4\\.3\\.1 \\| \\[[^\\]]+\\]\\(${held}insta-toolbox-web-4\\.3\\.1\\.zip\\) \\|$`, 'm'));
  assert.match(readme, new RegExp(`^\\| Chrome extension \\| On hold after 4\\.3\\.1 \\(repo-only 5\\.0 build\\) \\| \\[[^\\]]+\\]\\(${held}Insta-Toolbox-Extension-4\\.3\\.1\\.zip\\) \\|$`, 'm'));
  assert.doesNotMatch(readme, /^\| (?:Windows|macOS)[^|\n]*\| On hold after 4\.3\.1 \|/m);
});

test('release promotion matches the source version and retains exact-artifact validation', async () => {
  const workflow = await read('.github/workflows/release.yml');
  assert.ok(workflow.includes('node scripts/prepare-release-promotion.mjs'));
  assert.ok(workflow.includes('sha256sum --check --strict SHA256SUMS.txt'));
  assert.ok(workflow.includes('CI run is not for the current main commit'));
  const source = await read('userscripts/src/toolbox-shell.js');
  assert.ok(source.includes('grid-template-columns: minmax(0,1fr); min-width: 0;'));
  assert.ok(source.includes('.field > input:not([type="checkbox"]), .field > select'));
});
