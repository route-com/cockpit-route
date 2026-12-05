import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

test('shows separate workspace windows, a denied workspace and an absent window', async () => {
  const t = (key: string) => key;
  const calls: string[] = [];
  const h = loadHookModule(new URL('./CodexWorkspaceQuotas.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t }) },
    '../../stores/useCodexAccountStore': { useCodexAccountStore: () => 'login' },
    '@tauri-apps/api/core': { invoke: async (command: string, params: { accountId: string }) => {
      calls.push(command, params.accountId);
      return { directory_unavailable: true, rows: [
        { id: 'a', name: 'Personal', quota: { hourly_percentage: 84, hourly_window_present: true, weekly_window_present: false } },
        { id: 'b', name: 'Company', quota: { weekly_percentage: 23, weekly_window_present: true, hourly_window_present: false } },
        { id: 'c', name: 'Other', error: 'login required' },
        { id: 'd', name: 'Empty', quota: { hourly_percentage: 100, hourly_window_present: false, weekly_window_present: false } },
      ] };
    } },
  });
  h.render(() => h.exports.WorkspaceList({ id: 'login', mask: (name: string) => name }));
  await settlePromises();
  const html = renderToStaticMarkup(h.flush());
  assert.deepEqual(calls, ['codex_workspace_quotas', 'login']);
  for (const term of ['Personal', '84%', 'Company', '23%', 'login required', 'workspaceQuotas.authorize', 'workspaceQuotas.partial', 'workspaceQuotas.noWindow']) assert.ok(html.includes(term), term);
  assert.doesNotMatch(html, /100%/);
});
