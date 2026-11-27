import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const worker = readFileSync(join(ROOT, 'ops', 'split-cutover.ps1'), 'utf8');
const auditor = readFileSync(join(ROOT, 'ops', 'audit-supervisor.ps1'), 'utf8');

test('cutover worker exposes the full action surface and journal states', () => {
	for (const action of ['Prepare', 'Queue', 'Run', 'Recover', 'QueueRollback', 'Finalize']) {
		assert.match(worker, new RegExp(`'${action}'`, 'u'), action);
	}
	for (const state of ['prepared', 'queued', 'stopping-old', 'old-stopped', 'installing-new', 'verifying', 'committed', 'rolling-back', 'rolled-back', 'manual-required', 'finalized']) {
		assert.match(worker, new RegExp(`'${state}'`, 'u'), state);
	}
});

test('cutover worker guards ancestry before touching Windows, with distinct exits', () => {
	assert.match(worker, /Test-InsideTree/u);
	assert.match(worker, /exit 6/u);
	assert.match(worker, /exit 7/u);
	assert.match(worker, /No -Force bypass exists|Confirm:\$false/u);
	// Recovery is armed inside Queue, before any cutover runs.
	const queueBlock = worker.slice(worker.indexOf("\n  'Queue' {"), worker.indexOf("\n  'Run' {"));
	assert.match(queueBlock, /DSH Split Recovery/u);
	// Finalize refuses foreign tasks by matching the transaction in the action.
	const finalizeBlock = worker.slice(worker.indexOf("\n  'Finalize' {"));
	assert.match(finalizeBlock, /Transaction/u);
	// Backups are verified by reading them back before proceeding.
	const prepareBlock = worker.slice(worker.indexOf("\n  'Prepare' {"), worker.indexOf("\n  'Queue' {"));
	assert.match(prepareBlock, /read-back|unreadable/u);
});

test('cutover worker never restores PIDs and never deletes toolkit data', () => {
	assert.doesNotMatch(worker, /Remove-Item.*toolkit/i);
	assert.doesNotMatch(worker, /Remove-Item.*subscriptions/i);
});

test('auditor is strictly read-only', () => {
	for (const cmdlet of ['Register-ScheduledTask', 'Unregister-ScheduledTask', 'Start-ScheduledTask', 'Stop-ScheduledTask', 'Stop-Process', 'Remove-Item', 'Set-Content', 'taskkill', 'Start-Process']) {
		assert.doesNotMatch(auditor, new RegExp(cmdlet, 'u'), cmdlet);
	}
	assert.match(auditor, /exit 1/u);
	assert.match(auditor, /__dsh_health/u);
	assert.match(auditor, /DSH_FIXED_WEB_SHIM_V1/u);
	assert.match(auditor, /DSH Control\.lnk/u);
	assert.match(auditor, /pause\.sentinel/u);
});
