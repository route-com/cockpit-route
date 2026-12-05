import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

for (const fail of [false, true]) {
  test(fail ? 'keeps the measured subtotal on a source failure' : 'sums recorded tokens separately from estimates and cache', async () => {
    const h = loadHookModule(new URL('./CombinedTokenUsage.tsx', import.meta.url), {
      'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) },
      '../../services/codexInstanceService': { syncSessionUsage: async () => ({
        report: { totals: { totalTokens: 110, cachedInputTokens: 60 } }, errors: [],
      }) },
      '../../services/antigravityTokenUsageService': { syncAntigravityTokenUsage: async () => {
        if (fail) throw Error('offline');
        return { summary: { kpi: { exact: { totalTokens: 22 }, estimated: { totalTokens: 9 } },
          scan: { dataDirExists: true, warnings: [] } } };
      } },
    });
    h.render(() => h.exports.UsageBreakdown({ range: 'all' }));
    await settlePromises();
    const html = renderToStaticMarkup(h.flush());
    assert.match(html, fail ? /combinedUsage.subtotal<strong>110/ : /combinedUsage.total<strong>132/);
    assert.match(html, fail ? /combinedUsage.unavailable/ : /<td>22<\/td><td>9<\/td>/);
  });
}
