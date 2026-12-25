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
export function tagVersion(tag) {
  const match = /^setup-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) throw new Error(`Expected annotated Setup tag setup-vX.Y.Z, got ${tag}.`);
  return match.slice(1).join('.');
}
export function checkTag(version, tag, tags) {
  const requested = tagVersion(tag);
  if (requested !== version) throw new Error(`Tag ${tag} does not match installer/VERSION ${version}.`);
  const previous = newest(tags.filter(t => t !== tag));
  if (previous && compare(requested, previous) <= 0) {
    throw new Error(`Tag ${tag} is not newer than published Setup ${previous}.`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim().split(/\r?\n/);
  const tags = git('tag', '--list', 'setup-v*');
  const version = readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim();
  const tagIndex = process.argv.indexOf('--tag');
  if (tagIndex !== -1) {
    const tag = process.argv[tagIndex + 1];
    if (!tag) throw new Error('Pass --tag setup-vX.Y.Z.');
    checkTag(version, tag, tags);
    console.log(`Setup ${version} matches tag ${tag}.`);
  } else {
    const previous = newest(tags);
    const changed = previous ? git('diff', '--name-only', 'setup-v' + previous, 'HEAD', '--', 'installer/') : [];
    checkVersion(version, tags, changed);
  }
}
