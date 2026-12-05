import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

for (const fail of [false, true]) {
  test(fail ? 'keeps the measured subtotal on a source failure' : 'sums recorded tokens separately from estimates and cache', async () => {
    const h = loadHookModule(new URL('./CombinedTokenUsage.tsx', import.meta.url), {
      '../codex/CodexUsageTrend': { CodexUsageTrend: () => null },
      './CombinedUsageSpeed': { CombinedUsageSpeed: () => null },
      'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) },
      '../../services/codexInstanceService': { syncSessionUsage: async () => ({
        report: { totals: { totalTokens: 110, cachedInputTokens: 60, inputTokens: 90, outputTokens: 20, requestCount: 2 }, byDay: [], byModel: [{ key: "codex-model", totalTokens: 110, outputTokens: 20, requestCount: 2 }] }, errors: [],
      }) },
      '../../services/antigravityTokenUsageService': { syncAntigravityTokenUsage: async () => {
        if (fail) throw Error('offline');
        return { summary: { kpi: { exact: { totalTokens: 22, inputTokens: 12, outputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 1, thinkingTokens: 3 }, estimated: { totalTokens: 9 }, totalTurns: 1 },
          byModel: [], timeSeries: [], scan: { dataDirExists: true, warnings: [] } } };
      } },
    });
    h.render(() => h.exports.UsageBreakdown({ range: 'all' }));
    await settlePromises();
    const html = renderToStaticMarkup(h.flush());
    assert.match(html, /codex-model/);
    assert.match(html, fail ? /combinedUsage.subtotal<strong>110/ : /combinedUsage.total<strong>132/);
    assert.match(html, fail ? /combinedUsage.unavailable/ : /<td>22<\/td><td>9<\/td>/);
  });
}

test('uses aggregate time for output speed and the median for first response', () => {
  const h = loadHookModule(new URL('./CombinedUsageSpeed.tsx', import.meta.url), {
    'react-i18next': {}, '@tauri-apps/api/core': {}, '../../services/codexInstanceService': {},
  });
  const speed = h.exports.speedStatistics({ count: 2, units: 105, durationMs: 2100, firstMs: [400, 100, NaN] });
  assert.equal(speed.rate, 50);
  assert.equal(speed.first, 250);
  const empty = h.exports.speedStatistics({ count: 0, units: 0, durationMs: 0, firstMs: [] });
  assert.equal(empty.rate, null);
  assert.equal(empty.first, null);
});
