import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { buildAccountTransferBundle, importAllAccountsFromTransferJson } from './accountTransferService';

before(() => Object.defineProperty(globalThis, 'window', { configurable: true, value: {} }));
afterEach(clearMocks);
after(() => { Reflect.deleteProperty(globalThis, 'window'); });

test('one JSON moves accounts between stores, preserves existing workspaces and skips a repeated import', async () => {
  type Row = { id: string; email: string; notes: string };
  const row = (id: string, email = 'test@example.invalid'): Row => ({ id, email, notes: id });
  const codex = [row('workspace-1'), row('workspace-2')];
  const ag = [row('ag-local-id', 'ag@example.invalid')];
  const trae = [row('trae-1')];
  const stores = { codex, ag, trae };
  const writes: string[] = [];
  mockIPC((command, args) => {
    const group = command.includes('codex') ? 'codex' : command.includes('trae') ? 'trae' : 'ag';
    if (['list_codex_accounts', 'list_accounts', 'list_trae_accounts'].includes(command)) return stores[group];
    if (['export_codex_accounts', 'export_accounts', 'export_trae_accounts'].includes(command)) {
      return JSON.stringify(stores[group].map(record => group === 'ag' ? { email: record.email, notes: record.notes } : record));
    }
    if (['import_codex_from_json', 'import_from_json', 'import_trae_from_json'].includes(command)) {
      writes.push(command);
      const records = JSON.parse((args as { jsonContent: string }).jsonContent) as Row[];
      stores[group].push(...records.map(record => ({ ...record, id: record.id || 'new-local-id' })));
      return records;
    }
    if (command.startsWith('list_')) return [];
    assert.fail(command);
  });
  const file = await buildAccountTransferBundle('portable');
  assert.equal(file.summary.account_count, 4);
  assert.equal(file.platforms.trae_solo.account_count, 0);
  assert.equal(file.platforms.antigravity_ide.account_count, 0);
  const content = JSON.stringify(file);
  codex.splice(0, codex.length, { ...row('workspace-1'), notes: 'keep target notes' });
  ag.length = trae.length = 0;
  const first = await importAllAccountsFromTransferJson(content, { preserveExisting: true });
  assert.equal(first.imported_count, 3);
  assert.equal(first.details.find(d => d.platform === 'codex')?.existing_count, 1);
  assert.equal(codex[0].notes, 'keep target notes');
  assert.deepEqual(codex.map(a => a.id), ['workspace-1', 'workspace-2']);
  assert.equal(ag[0].id, 'new-local-id');
  writes.length = 0;
  const second = await importAllAccountsFromTransferJson(content, { preserveExisting: true });
  assert.equal(second.details.reduce((n, d) => n + (d.existing_count ?? 0), 0), 4);
  assert.equal(second.imported_count, 0);
  assert.deepEqual(writes, []);
});

test('rejects a different format before importing anything', async () => {
  mockIPC(command => assert.fail(command));
  await assert.rejects(importAllAccountsFromTransferJson('{"other":true}', { preserveExisting: true }), /invalid_bundle_schema/);
});
