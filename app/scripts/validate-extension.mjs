#!/usr/bin/env node
/**
 * Validates the built Chrome MV3 extension at app/dist/.
 *
 * Why this exists: web-ext lint (Mozilla's tool) only knows the Firefox
 * WebExtensions schema — it errors on Chrome-only fields like
 * background.service_worker and demands gecko.id. There's no Chrome-aware
 * equivalent shipped by Google, so we validate the bits we care about
 * ourselves.
 *
 * Checks performed:
 * 1. manifest.json parses as JSON.
 * 2. manifest_version === 3.
 * 3. Required string fields present and non-empty: name, version, description.
 * 4. background.service_worker file exists in dist/.
 * 5. Every entry HTML referenced by options_page / side_panel.default_path
 *    exists in dist/.
 * 6. Every icon path in icons + action.default_icon resolves under dist/.
 * 7. Every web_accessible_resources entry resolves (globs allowed; we test
 *    by checking that at least one file matches each pattern).
 * 8. version string matches semver-ish pattern (digits + dots, no pre-release
 *    tags — Chrome Web Store rejects those).
 * 9. permissions array contains only known Chrome MV3 permissions
 *    (warn-only — new permissions get added as Chrome evolves).
 * 10. The i18next runtime (UI-only) is not reachable from the service worker
 *    or the content scripts. MV3 service workers forbid `import()` — used to
 *    lazy-load the locale catalogs — and react-i18next would drag React into
 *    the worker. We walk the static import graph of background.js and check
 *    every content script bundle for an i18next-core-only string.
 * 11. No `_test*` test-only helpers leak into the background entrypoint source
 *    (`src/entrypoints/background.ts`) or into the built `dist/background.js`
 *    bundle graph.
 *
 * Exits 0 on success, 1 on any failure. Prints a checklist-style report.
 *
 * No fallbacks: missing files / invalid manifest = hard error.
 */

import { readFileSync, existsSync, statSync } from 'node:fs';
import { glob } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(__dirname, '..');
const distDir = resolve(appDir, 'dist');
const manifestPath = resolve(distDir, 'manifest.json');

let errors = 0;
let warnings = 0;

const fail = (msg) => {
	console.error(`✘ ${msg}`);
	errors += 1;
};
const warn = (msg) => {
	console.warn(`! ${msg}`);
	warnings += 1;
};
const ok = (msg) => {
	console.log(`✓ ${msg}`);
};

// 0. dist/ exists
if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
	fail(`dist/ not found at ${distDir} — run 'npm run build' first`);
	process.exit(1);
}

// 1. manifest parses
let manifest;
try {
	manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	ok('manifest.json parses as valid JSON');
} catch (err) {
	fail(`manifest.json invalid JSON: ${err.message}`);
	process.exit(1);
}

// 2. manifest_version
if (manifest.manifest_version !== 3) {
	fail(`manifest_version must be 3 (got ${manifest.manifest_version})`);
} else {
	ok('manifest_version is 3');
}

// 3. Required fields
for (const field of ['name', 'version', 'description']) {
	if (typeof manifest[field] !== 'string' || manifest[field].trim() === '') {
		fail(`manifest.${field} is missing or empty`);
	} else {
		ok(`manifest.${field} present`);
	}
}

// 4. background.service_worker
if (!manifest.background || typeof manifest.background !== 'object') {
	fail('manifest.background is missing');
} else if (typeof manifest.background.service_worker !== 'string') {
	fail('manifest.background.service_worker must be a string path (MV3)');
} else {
	const swPath = resolve(distDir, manifest.background.service_worker);
	if (!existsSync(swPath)) {
		fail(`background.service_worker file missing: ${manifest.background.service_worker}`);
	} else {
		ok(`background.service_worker → ${manifest.background.service_worker}`);
	}
}

// 5. options_page, side_panel, sandbox pages, offscreen, and content_scripts
const htmlEntries = [];
if (manifest.options_page) htmlEntries.push(['options_page', manifest.options_page]);
if (manifest.side_panel?.default_path) {
	htmlEntries.push(['side_panel.default_path', manifest.side_panel.default_path]);
}
for (const page of manifest.sandbox?.pages ?? []) {
	htmlEntries.push(['sandbox.pages', page]);
}
if (Array.isArray(manifest.permissions) && manifest.permissions.includes('offscreen')) {
	htmlEntries.push(['offscreen', 'offscreen.html']);
}
for (const [key, value] of htmlEntries) {
	const p = resolve(distDir, value);
	if (!existsSync(p)) {
		fail(`${key} file missing: ${value}`);
	} else {
		ok(`${key} → ${value}`);
	}
}
for (const script of manifest.content_scripts ?? []) {
	for (const js of script.js ?? []) {
		const p = resolve(distDir, js);
		if (!existsSync(p)) {
			fail(`content_scripts file missing: ${js}`);
		} else {
			ok(`content_script → ${js}`);
		}
	}
}

// 6. Icons
const iconsToCheck = new Set();
if (manifest.icons && typeof manifest.icons === 'object') {
	for (const v of Object.values(manifest.icons)) {
		if (typeof v === 'string') iconsToCheck.add(v);
	}
}
if (manifest.action?.default_icon) {
	const di = manifest.action.default_icon;
	if (typeof di === 'string') iconsToCheck.add(di);
	else if (typeof di === 'object') {
		for (const v of Object.values(di)) {
			if (typeof v === 'string') iconsToCheck.add(v);
		}
	}
}
for (const icon of iconsToCheck) {
	const p = resolve(distDir, icon);
	if (!existsSync(p)) {
		fail(`icon file missing: ${icon}`);
	}
}
if (iconsToCheck.size > 0 && errors === 0) {
	ok(`${iconsToCheck.size} icon path(s) resolved under dist/`);
}

// 7. web_accessible_resources (glob-aware)
if (Array.isArray(manifest.web_accessible_resources)) {
	for (const block of manifest.web_accessible_resources) {
		if (!Array.isArray(block.resources)) continue;
		for (const pattern of block.resources) {
			// Node 22+ built-in fs/promises.glob accepts both literal paths and globs
			const matches = [];
			for await (const match of glob(pattern, { cwd: distDir })) {
				matches.push(match);
			}
			if (matches.length === 0) {
				warn(`web_accessible_resources pattern matched 0 files: ${pattern}`);
			}
		}
	}
	ok(`web_accessible_resources patterns checked (${manifest.web_accessible_resources.length} block(s))`);
}

// 8. version string
if (typeof manifest.version === 'string' && !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
	fail(`manifest.version "${manifest.version}" not accepted by Chrome Web Store (must be 1-4 dot-separated integers, no pre-release tags)`);
} else if (manifest.version) {
	ok(`manifest.version "${manifest.version}" matches CWS format`);
}

// 9. permissions sanity check (warn-only)
const knownPermissions = new Set([
	'activeTab', 'alarms', 'background', 'bookmarks', 'browsingData',
	'clipboardRead', 'clipboardWrite', 'contentSettings', 'contextMenus',
	'cookies', 'debugger', 'declarativeContent', 'declarativeNetRequest',
	'declarativeNetRequestWithHostAccess', 'declarativeNetRequestFeedback',
	'desktopCapture', 'documentScan', 'downloads', 'enterprise.deviceAttributes',
	'enterprise.hardwarePlatform', 'enterprise.networkingAttributes',
	'enterprise.platformKeys', 'fileBrowserHandler', 'fileSystemProvider',
	'fontSettings', 'gcm', 'geolocation', 'history', 'identity', 'idle',
	'loginState', 'management', 'nativeMessaging', 'notifications',
	'offscreen', 'pageCapture', 'platformKeys', 'power', 'printerProvider',
	'printing', 'printingMetrics', 'privacy', 'processes', 'proxy',
	'scripting', 'search', 'sessions', 'sidePanel', 'storage', 'system.cpu',
	'system.display', 'system.memory', 'system.storage', 'tabCapture',
	'tabGroups', 'tabs', 'topSites', 'tts', 'ttsEngine', 'unlimitedStorage',
	'vpnProvider', 'wallpaper', 'webNavigation', 'webRequest',
	'webRequestBlocking', 'webRequestAuthProvider',
]);
if (Array.isArray(manifest.permissions)) {
	for (const p of manifest.permissions) {
		if (!knownPermissions.has(p)) {
			warn(`permission "${p}" not in known Chrome MV3 list — is this intentional?`);
		}
	}
	ok(`${manifest.permissions.length} permission(s) checked`);
}

// 10. i18next must stay out of the service worker and content scripts
const I18NEXT_SIGNATURE = 'i18next is already initialized';
const STATIC_IMPORT_RE = /(?:^|[;\s}])import\s*(?:[^'"()]*?\bfrom\s*)?["'](\.{1,2}\/[^"']+)["']/g;

function reachableFiles(entry) {
	const seen = new Set();
	const queue = [resolve(distDir, entry)];
	while (queue.length > 0) {
		const file = queue.pop();
		if (seen.has(file)) continue;
		if (!existsSync(file)) {
			fail(`static import target missing: ${file}`);
			continue;
		}
		seen.add(file);
		const code = readFileSync(file, 'utf8');
		for (const match of code.matchAll(STATIC_IMPORT_RE)) {
			queue.push(resolve(dirname(file), match[1]));
		}
	}
	return seen;
}

const workerAndContentEntries = [];
if (typeof manifest.background?.service_worker === 'string') {
	workerAndContentEntries.push(manifest.background.service_worker);
}
for (const script of manifest.content_scripts ?? []) {
	for (const js of script.js ?? []) workerAndContentEntries.push(js);
}
let i18nLeaks = 0;
for (const entry of workerAndContentEntries) {
	for (const file of reachableFiles(entry)) {
		if (readFileSync(file, 'utf8').includes(I18NEXT_SIGNATURE)) {
			fail(`i18next runtime reachable from ${entry} via ${file.slice(distDir.length + 1)} — the i18n instance is UI-only (src/i18n/instance.ts)`);
			i18nLeaks += 1;
		}
	}
}
if (i18nLeaks === 0) {
	ok(`i18next runtime absent from service worker and content scripts (${workerAndContentEntries.length} entry point(s) walked)`);
}

// 11. No `_test*` helpers in background entrypoint source or built service worker bundle
const TEST_EXPORT_DECL_RE = /\bexport\s+(?:const|let|var|async\s+function|function|class)\s+(_test\w*)\b/g;
const TEST_EXPORT_LIST_RE = /\bexport\s*\{([^}]*)\}/g;
const TEST_SYMBOL_RE = /\b(_test[A-Z]\w*)\b/g;

function findTestExportsInCode(code) {
	const found = new Set();
	for (const match of code.matchAll(TEST_EXPORT_DECL_RE)) {
		found.add(match[1]);
	}
	for (const match of code.matchAll(TEST_EXPORT_LIST_RE)) {
		for (const item of match[1].split(',')) {
			const trimmed = item.trim();
			if (!trimmed) continue;
			const parts = trimmed.split(/\s+as\s+/);
			const exportedName = (parts[parts.length - 1] ?? '').trim();
			if (exportedName.startsWith('_test')) found.add(exportedName);
		}
	}
	return [...found];
}

let testHelperLeaks = 0;
if (typeof manifest.background?.service_worker === 'string') {
	for (const file of reachableFiles(manifest.background.service_worker)) {
		const code = readFileSync(file, 'utf8');
		const leaked = new Set(findTestExportsInCode(code));
		for (const match of code.matchAll(TEST_SYMBOL_RE)) {
			leaked.add(match[1]);
		}
		if (leaked.size > 0) {
			fail(
				`test-only helper(s) leaked into production bundle ${file.slice(distDir.length + 1)}: ${[...leaked].join(', ')}`,
			);
			testHelperLeaks += 1;
		}
	}
}

const bgSourcePath = resolve(appDir, 'src/entrypoints/background.ts');
if (!existsSync(bgSourcePath)) {
	fail(`background entrypoint source missing: ${bgSourcePath}`);
	testHelperLeaks += 1;
} else {
	const sourceLeaked = findTestExportsInCode(readFileSync(bgSourcePath, 'utf8'));
	if (sourceLeaked.length > 0) {
		fail(
			`test-only export(s) found in src/entrypoints/background.ts: ${sourceLeaked.join(', ')} — extract to sibling module instead`,
		);
		testHelperLeaks += 1;
	}
}

if (testHelperLeaks === 0) {
	ok('no _test* helpers exported in background entrypoint or leaked into dist/background.js');
}

// Summary
console.log('');
if (errors > 0) {
	console.error(`✘ Validation failed: ${errors} error(s), ${warnings} warning(s)`);
	process.exit(1);
}
console.log(`✓ Validation passed (${warnings} warning(s))`);
process.exit(0);
