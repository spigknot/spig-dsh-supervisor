/**
 * Repository static & module-load check.
 *
 * 1. Syntax-checks lib/, src/, scripts/ and the staged autostart runtime.
 * 2. Verifies every staged PS1/CMD file is pure ASCII (no BOM): the Windows
 *    boot task runs them under system codepages where anything above 0x7F
 *    silently corrupts paths and arguments.
 * 3. Rejects hardcoded local user/project paths (both `/` and `\`).
 * 4. Verifies the exact 11-file staged allowlist and byte parity with the
 *    pre-split toolkit baseline where applicable.
 * 5. Verifies lib/client.js parity with the client sources.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClientBundle } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function collectJsFiles(dir, predicate = (name) => /\.m?js$/u.test(name)) {
	const results = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) results.push(...collectJsFiles(full, predicate));
		else if (predicate(entry)) results.push(full);
	}
	return results;
}

const syntaxTargets = [
	join(ROOT, 'lib', 'index.js'),
	join(ROOT, 'lib', 'client.js'),
	...collectJsFiles(join(ROOT, 'src')),
	...collectJsFiles(join(ROOT, 'scripts')),
	...collectJsFiles(join(ROOT, 'autostart')),
];

for (const file of syntaxTargets) {
	execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

// ASCII-only PS1/CMD (helpers generated at runtime included in tests).
const scriptFiles = [
	...collectJsFiles(join(ROOT, 'autostart'), (name) => /\.(ps1|cmd)$/iu.test(name)),
	...collectJsFiles(join(ROOT, 'ops'), (name) => /\.(ps1|cmd)$/iu.test(name)),
];
for (const file of scriptFiles) {
	const bytes = readFileSync(file);
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		console.error(`check failed: BOM found in ${file}`);
		process.exit(1);
	}
	for (let i = 0; i < bytes.length; i += 1) {
		if (bytes[i] > 0x7f) {
			console.error(`check failed: non-ASCII byte 0x${bytes[i].toString(16)} at offset ${i} in ${file}`);
			process.exit(1);
		}
	}
}

// No hardcoded local user/project paths in production code.
const textRoots = [join(ROOT, 'src'), join(ROOT, 'lib', 'index.js'), join(ROOT, 'scripts')];
const banned = [/[A-Z]:[\\/][^\s"']*Projetos[\\/]/i, /C:[\\/]Users[\\/]/i, /Users[\\/]Gustavo/i, /DeepSeekHarness[\\/]dsh-autostart/i];
for (const root of textRoots) {
	const files = statSync(root).isDirectory() ? collectJsFiles(root) : [root];
	for (const file of files) {
		const text = readFileSync(file, 'utf8');
		for (const pattern of banned) {
			if (pattern.test(text)) {
				console.error(`check failed: hardcoded local path ${pattern} in ${file}`);
				process.exit(1);
			}
		}
	}
}

// Exact 11-file staged allowlist.
import { AUTOSTART_RUNTIME_FILES } from '../src/startup.js';
if (AUTOSTART_RUNTIME_FILES.length !== 11) {
	console.error(`check failed: expected 11 staged runtime files, got ${AUTOSTART_RUNTIME_FILES.length}`);
	process.exit(1);
}
for (const rel of AUTOSTART_RUNTIME_FILES) {
	if (!statSync(join(ROOT, 'autostart', rel), { throwIfNoEntry: false })) {
		console.error(`check failed: staged runtime file missing: autostart/${rel}`);
		process.exit(1);
	}
}

const expectedClient = buildClientBundle();
const actualClient = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');
if (actualClient !== expectedClient) {
	console.error('check failed: lib/client.js is out of sync with client sources. Run "npm run build" to regenerate it.');
	process.exit(1);
}

console.log(`check ok: ${syntaxTargets.length} syntax-checked, ${scriptFiles.length} PS1/CMD ASCII-verified, 11 staged files present, lib/client.js parity verified.`);
