import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';
import { buildRegexArtifacts } from './build-regex.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundleDir = path.join(root, 'bundles', 'web');
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const swSource = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

const files = fs.readdirSync(bundleDir).sort();
const entryFile = files.find(f => /^entry-[0-9a-f]{10}\.js$/.test(f));
const canonFile = files.find(f => /^canon-data-[0-9a-f]{10}\.js$/.test(f));
const workerFile = files.find(f => /^timeline-storage-worker-[0-9a-f]{10}\.js$/.test(f));

assert.ok(entryFile, 'Missing content-hashed entry-<hash>.js in bundles/web/');
assert.ok(canonFile, 'Missing content-hashed canon-data-<hash>.js in bundles/web/');
assert.ok(workerFile, 'Missing content-hashed timeline-storage-worker-<hash>.js in bundles/web/');
assert.ok(files.includes('app.js'), 'Missing unhashed version bridge bundles/web/app.js');
assert.equal(files.length, 4, `Unexpected stale bundle files in bundles/web/: ${files.join(', ')}`);

const appBridge = fs.readFileSync(path.join(bundleDir, 'app.js'), 'utf8');
assert.ok(appBridge.includes(`./${entryFile}`), 'bundles/web/app.js must reference current entry hash');

const entryCode = fs.readFileSync(path.join(bundleDir, entryFile), 'utf8');
assert.ok(entryCode.includes(`./${canonFile}`), 'entry bundle must externalize 11MB canon data chunk');
assert.ok(entryCode.includes(`./${workerFile}`), 'entry bundle must point to content-hashed worker bundle');

assert.ok(indexHtml.includes(`href="bundles/web/${entryFile}"`), 'index.html must modulepreload entry chunk');
assert.ok(indexHtml.includes(`href="bundles/web/${canonFile}"`), 'index.html must modulepreload canon chunk');
assert.match(indexHtml, /<script type="module" src="bundles\/web\/app\.js\?v=\d+"><\/script>/);

// Positive & negative regex verification for content-hashed immutable cache matcher
const immutableMatcher = /^\/bundles\/web\/[a-z0-9-]+-[0-9a-f]{10}\.js$/i;
assert.equal(immutableMatcher.test(`/bundles/web/${entryFile}`), true);
assert.equal(immutableMatcher.test(`/bundles/web/${canonFile}`), true);
assert.equal(immutableMatcher.test(`/bundles/web/${workerFile}`), true);
assert.equal(immutableMatcher.test('/bundles/web/app.js'), false);
assert.equal(immutableMatcher.test('/js/app.js'), false);
assert.equal(immutableMatcher.test('/js/ui/api-config-form.js'), false);
assert.ok(swSource.includes('CONTENT_HASHED_BUNDLE_PATH'), 'sw.js must exempt content-hashed bundles from no-store revalidation');

// Verify standalone single-file HTML / SillyTavern bundle parses without identifier collisions,
// unescaped </script> truncation, or classic-script import.meta errors.
const { outFile: standaloneHtmlPath } = await bundle();
const standaloneHtml = fs.readFileSync(standaloneHtmlPath, 'utf8');
const inlineScripts = [...standaloneHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
assert.equal(inlineScripts.length, 2, `Expected exactly 2 inline <script> blocks in standalone HTML, found ${inlineScripts.length}`);
for (let idx = 0; idx < inlineScripts.length; idx++) {
  new vm.Script(inlineScripts[idx], { filename: `naruto-rpg-bundle-script-${idx}.js` });
}
assert.ok(inlineScripts[1].length > 3_000_000, 'Main standalone bundle script appears unexpectedly truncated');
assert.ok(inlineScripts[1].includes('URL.createObjectURL(new Blob('), 'Standalone bundle must inline timeline worker as a self-contained Blob URL');

// Verify Tavern regex JSON artifacts use the mobile-safe micro-loader (<32 KB, zero ```/$1/{{}} corruption tokens)
const regexFiles = buildRegexArtifacts();
assert.equal(regexFiles.length, 2);
for (const rf of regexFiles) {
  const sizeBytes = fs.statSync(rf).size;
  assert.ok(sizeBytes > 1000 && sizeBytes < 32_768, `Tavern regex JSON must stay lightweight (<32KB) for mobile import, got ${sizeBytes} bytes`);
  const parsed = JSON.parse(fs.readFileSync(rf, 'utf8'));
  const innerHtml = parsed.replaceString.replace(/^\n```html\n/, '').replace(/\n```$/, '');
  assert.equal(/```/.test(innerHtml), false, 'Tavern loader inner HTML must not contain triple backticks');
  assert.equal(/\$\d/.test(innerHtml), false, 'Tavern loader inner HTML must not contain $0..$9 regex capture tokens');
  assert.equal(/\{\{/.test(innerHtml), false, 'Tavern loader inner HTML must not contain {{...}} macro tokens');
  const loaderScripts = [...innerHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  assert.equal(loaderScripts.length, 1);
  new vm.Script(loaderScripts[0], { filename: 'tavern-micro-loader.js' });
}

console.log(`PASS web bundles regression: ${entryFile}, ${canonFile}, ${workerFile} + standalone & Tavern micro-loader checks`);
