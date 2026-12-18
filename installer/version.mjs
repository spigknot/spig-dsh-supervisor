import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const compare = (a, b) => {
  const right = b.split('.').map(Number);
  return a.split('.').map((n, i) => Number(n) - right[i]).find(Boolean) || 0;
};
function newest(tags) {
  return tags.filter(t => t.startsWith('setup-v')).map(t => t.slice(7)).filter(v => semver.test(v)).sort(compare).at(-1);
}
export function checkVersion(version, tags, changed) {
  const previous = newest(tags);
  const affectsSetup = changed.some(f => /^installer\/(?!tests\/|README\.md$|version\.mjs$)/.test(f));
  if (!semver.test(version) || (previous && affectsSetup && compare(version, previous) <= 0)) {
    throw new Error(`Increase installer/VERSION beyond ${previous || '0.0.0'} before changing Setup.`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim().split(/\r?\n/);
  const tags = git('tag', '--list', 'setup-v*');
  const previous = newest(tags);
  const changed = previous ? git('diff', '--name-only', 'setup-v' + previous, 'HEAD', '--', 'installer/') : [];
  checkVersion(readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim(), tags, changed);
}
