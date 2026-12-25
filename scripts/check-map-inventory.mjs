/**
 * Inventory coverage gate for the detail map (docs/MAPA-SUPERVISOR.md).
 *
 * The root map (MAPA-SUPERVISOR.md) is the task router; the detail map keeps the
 * file -> responsibility tables. This gate compares two exact sets:
 *
 *   - declared: every first-column cell of the tables annotated with
 *     `<!-- inventario: coluna=N -->`, which must hold a root-relative path;
 *   - existing: every production source in scope, read from the worktree.
 *
 * Prose, routes, state paths and the pre-split history are never counted. A
 * source without a line is an orphan; a line pointing at a removed file is a
 * ghost; the same path declared twice is a duplicate. Git failure fails closed.
 *
 * Scope (documented in the map itself): src/, autostart/, ops/, scripts/, installer/,
 * locale/, lib/index.js, .github/workflows/ and the root manifests/docs.
 * Deliberately out of scope: test/ (covered by file names in its own section),
 * docs/history/ and the generated lib/client.js.
 *
 * Importable: checkInventoryCoverage({ root, mapText, runGit }) and
 * inventoryScopeFiles(files). CLI: node scripts/check-map-inventory.mjs
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MAP = 'docs/MAPA-SUPERVISOR.md';
const ANNOTATION = /<!--\s*inventario:\s*coluna=(\d+)\s*-->/gu;

const ROOT_FILES = new Set([
	'package.json',
	'cordis.patch.yml',
	'icon.svg',
	'README.md',
	'LICENSE',
	'MAPA-SUPERVISOR.md',
	'RECOVERY.md',
	'UPDATE.md',
]);

const SCOPE_PREFIXES = [/^installer\//u, /^src\//u, /^autostart\//u, /^ops\//u, /^scripts\//u, /^locale\//u, /^\.github\/workflows\//u];

/** Files that must be declared by exact path in the detail map. */
export function inventoryScopeFiles(files) {
	return files
		.filter((file) => {
			if (file === 'lib/client.js') return false; // generated bundle, never read for orientation
			if (file === 'lib/index.js') return true;
			if (file.startsWith('docs/history/')) return false;
			if (file.startsWith('docs/')) return file.endsWith('.md');
			if (SCOPE_PREFIXES.some((re) => re.test(file))) return true;
			return ROOT_FILES.has(file);
		})
		.sort();
}

const CELL = /^\|\s*(.*?)\s*$/u;
const EXACT_PATH = /^`([^`]+)`$/u;

/** A declared cell must be exactly one backticked, root-relative path. */
function isRootRelativePath(token) {
	if (!token || token.startsWith('/') || token.startsWith('\\')) return false;
	if (/^[A-Za-z]:/u.test(token)) return false;
	if (token.split('/').some((part) => part === '..' || part === '.' || part === '')) return false;
	return true;
}

/**
 * Declared paths: the path column of every inventory table.
 *
 * A table declares its path column either explicitly with
 * `<!-- inventario: coluna=N -->` right above it, or implicitly through its
 * header: a first cell `Arquivo` means column 1, any other cell `Arquivo` means
 * that column (the symbol-keyed `| Símbolo | Arquivo |` shape). Tables without
 * either (state paths, routes, endpoints) are not inventories and are ignored.
 */
export function declaredInventoryPaths(mapText) {
	const lines = mapText.split('\n');
	const declared = [];
	const problems = [];
	const tables = [];
	let pending = 0;
	let active = 0;
	let rows = null;
	for (const line of lines) {
		const annotation = [...line.matchAll(ANNOTATION)];
		if (annotation.length > 0) {
			pending = Number(annotation[annotation.length - 1][1]);
			continue;
		}
		if (!line.startsWith('|')) {
			active = 0;
			rows = null;
			continue;
		}
		const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
		if (active === 0) {
			if (cells.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue; // separator of a non-inventory table
			const headerColumn = cells.indexOf('Arquivo') + 1;
			const column = pending || headerColumn;
			pending = 0;
			if (column === 0) continue;
			active = column;
			rows = [];
			tables.push({ column, paths: rows });
			continue; // header row
		}
		if (cells.length < active) {
			problems.push(`inventory row shorter than the declared path column (${cells.length} cell(s), need column ${active}): ${line.trim()}`);
			continue;
		}
		if (cells.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue; // separator row
		const match = EXACT_PATH.exec(cells[active - 1]);
		if (!match || !isRootRelativePath(match[1])) {
			problems.push(`inventory line is not a root-relative path: ${line.trim()}`);
			continue;
		}
		declared.push(match[1]);
		rows.push(match[1]);
	}
	return { declared, problems, tables };
}

export const GIT_FILES_ARGS = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];

/** Sanitizers applied to every git invocation: a broken inherited
 * GIT_CONFIG_COUNT (set without matching KEY/VALUE vars) must not break
 * the gate on this host — same treatment as scripts/code-map.mjs. */
export const GIT_ENV_OVERRIDES = { GIT_CONFIG_COUNT: '0' };

function defaultRunGit(root) {
	return execFileSync('git', GIT_FILES_ARGS, {
		cwd: root,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, ...GIT_ENV_OVERRIDES },
	});
}

/**
 * Files git knows about, narrowed to what the disk actually has.
 *
 * `git ls-files --cached` keeps reporting a tracked path whose removal was not
 * staged yet, so the raw listing alone would hide that deletion from the ghost
 * check. Anything git reports that is not a regular file on disk (deleted but
 * tracked, replaced by a directory, broken symlink) is dropped here.
 */
export function worktreeFilesFrom(runGit, root) {
	const raw = runGit(root);
	return String(raw)
		.split('\0')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.filter((entry) => {
			try {
				return statSync(join(root, entry), { throwIfNoEntry: false })?.isFile() === true;
			} catch {
				return false;
			}
		});
}

export function checkInventoryCoverage({
	root = ROOT,
	mapPath = DEFAULT_MAP,
	mapText = readFileSync(join(root, mapPath), 'utf8'),
	worktreeFiles,
	runGit = defaultRunGit,
} = {}) {
	const errors = [];
	let files = worktreeFiles;
	if (files === undefined) {
		try {
			files = worktreeFilesFrom(runGit, root);
		} catch (error) {
			const message = error?.stderr ? String(error.stderr).trim() : String(error?.message ?? error);
			return {
				errors: [`could not enumerate worktree files with git (fails closed): ${message}`],
				scopeFiles: 0,
				covered: 0,
				orphans: [],
				ghosts: [],
				duplicates: [],
				mapPath,
			};
		}
	}
	const scope = inventoryScopeFiles(files);
	const { declared, problems, tables } = declaredInventoryPaths(mapText);
	errors.push(...problems);

	// A keyed table (`symbol | file | comment`) may legitimately list the same file
	// on several rows; only unkeyed inventory tables (`file | responsibility`) are
	// subject to the one-line-per-file rule.
	const unkeyed = new Map();
	for (const table of tables) {
		if (table.column > 1) continue;
		for (const file of table.paths) unkeyed.set(file, (unkeyed.get(file) ?? 0) + 1);
	}
	const duplicates = [...unkeyed].filter(([, count]) => count > 1).map(([file]) => file).sort();
	if (duplicates.length > 0) {
		errors.push(`paths declared more than once (${duplicates.length}):\n  - ${duplicates.join('\n  - ')}`);
	}

	const declaredSet = new Set(declared);
	const existing = new Set(files);
	const orphans = scope.filter((file) => !declaredSet.has(file));
	if (orphans.length > 0) {
		errors.push(`sources with no line in ${mapPath} (${orphans.length}):\n  - ${orphans.join('\n  - ')}`);
	}

	const ghosts = declared.filter((file) => {
		if (existing.has(file)) return false;
		try {
			return !statSync(join(root, file), { throwIfNoEntry: false })?.isFile();
		} catch {
			return true;
		}
	});
	if (ghosts.length > 0) {
		errors.push(`lines pointing at files that no longer exist (${ghosts.length}):\n  - ${ghosts.join('\n  - ')}`);
	}

	return {
		errors,
		scopeFiles: scope.length,
		covered: scope.length - orphans.length,
		declared: declared.length,
		orphans,
		ghosts,
		duplicates,
		mapPath,
	};
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
	const mapIndex = process.argv.indexOf('--map');
	const mapPath = mapIndex === -1 ? DEFAULT_MAP : process.argv[mapIndex + 1];
	const result = checkInventoryCoverage({ mapPath });
	if (result.errors.length > 0) {
		console.error(`check-map-inventory FAILED (${mapPath}):\n- ${result.errors.join('\n- ')}`);
		process.exit(1);
	}
	console.log(`inventory ok: ${result.covered}/${result.scopeFiles} sources covered by ${mapPath} (${result.declared} declared paths, no ghosts, no unkeyed duplicates).`);
}
