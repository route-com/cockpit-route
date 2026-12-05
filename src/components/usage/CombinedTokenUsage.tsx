import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react';
import { querySessionUsage, syncSessionUsage } from '../../services/codexInstanceService';
import { syncAntigravityTokenUsage } from '../../services/antigravityTokenUsageService';
import { buildCodexSessionUsageQuery } from '../../utils/codexSessionUsageQuery';
import type { CodexSessionUsageRange } from '../../utils/codexStatsRangePreference';
import { CodexUsageTrend, type UsageTrendPoint } from '../codex/CodexUsageTrend';
import { CombinedUsageSpeed } from './CombinedUsageSpeed';
import './combinedTokenUsage.css';

const ranges: CodexSessionUsageRange[] = ['all', 'today', '7d', '30d', 'month'];

interface Usage {
  exact: number;
  estimated: number;
  partial: boolean;
  input: number;
  output: number;
  cache: number;
  thinking?: number;
  cost?: number;
  count: number;
  days: { day: string; total: number }[];
  models: { name: string; total: number; output: number; count: number }[];

}

async function loadCodex(range: CodexSessionUsageRange): Promise<Usage> {
  const query = { ...buildCodexSessionUsageQuery(range), includeProjects: false };
  const sync = await syncSessionUsage({ query });
  const report = sync.report ?? await querySessionUsage(query);
  return {
    exact: report.totals.totalTokens,
    input: report.totals.inputTokens, output: report.totals.outputTokens,
    cache: report.totals.cachedInputTokens, count: report.totals.requestCount,
    cost: report.totals.estimatedCostUsd,
    days: report.byDay.map(r => ({ day: r.key, total: r.totalTokens })),
    models: report.byModel.map(r => ({ name: r.label || r.key, total: r.totalTokens, output: r.outputTokens, count: r.requestCount })),
    estimated: 0,
    partial: report.deferredFiles > 0 || report.lastErrorCount > 0 || sync.errors.length > 0,
  };
}

async function loadAntigravity(range: CodexSessionUsageRange): Promise<Usage> {
  const { summary } = await syncAntigravityTokenUsage(false, { preset: range, granularity: 'day', pageSize: 1 });
  return {
    exact: summary.kpi.exact.totalTokens,
    input: summary.kpi.exact.inputTokens, output: summary.kpi.exact.outputTokens,
    cache: summary.kpi.exact.cacheReadTokens + summary.kpi.exact.cacheWriteTokens,
    thinking: summary.kpi.exact.thinkingTokens, count: summary.kpi.totalTurns,
    cost: summary.kpi.estimatedCostUsd,
    days: summary.timeSeries.map(r => ({ day: r.startDate, total: r.exact.totalTokens })),
    models: summary.byModel.map(r => ({ name: r.modelDisplayName || r.modelId, total: r.exact.totalTokens,
      output: r.exact.outputTokens, count: r.turnCount })),
    estimated: summary.kpi.estimated.totalTokens,
    partial: summary.scan.warnings.length > 0 ||
      (!summary.scan.dataDirExists && !summary.kpi.totalConversations),
  };
}

export function UsageBreakdown({ range }: { range: CodexSessionUsageRange }) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState<PromiseSettledResult<Usage>[] | null>(null);
  useEffect(() => {
    let current = true;
    Promise.allSettled([loadCodex(range), loadAntigravity(range)]).then((rows) => {
      if (current) setResult(rows);
    });
    return () => { current = false; };
  }, [range]);

  const [scope, setScope] = useState('all');
  if (!result) return <p role="status">{t('combinedUsage.loading')}</p>;
  const labels = ['GPT / Codex', 'Antigravity'];
  const visible = result.map((row, i) => ({ row, label: labels[i], i })).filter(r => scope === 'all' || scope === String(r.i));
  const ready = visible.map(r => r.row).flatMap(row => row.status === 'fulfilled' ? [row.value] : []);
  const partial = ready.length < visible.length || ready.some(row => row.partial);
  const format = (n: number) => n.toLocaleString(i18n.language);
  const exact = ready.reduce((sum, row) => sum + row.exact, 0);
  const days = new Map<string, number>();
  for (const source of ready) for (const { day, total } of source.days) {
    days.set(day, (days.get(day) ?? 0) + total);
  }
  const trend: UsageTrendPoint[] = [...days].sort(([a],[b]) => a.localeCompare(b))
    .map(([day, totalTokens]) => ({ bucketStart: new Date(day + 'T00:00:00').getTime(),
      usage: { totalTokens, requestCount: 0, estimatedCostUsd: 0 } }))
    .filter(p => Number.isFinite(p.bucketStart));
  const models = visible.flatMap(({ row, label }) => row.status === 'fulfilled'
    ? row.value.models.map(model => ({ ...model, label })) : []).sort((a,b) => b.total-a.total);
  return <div aria-live="polite">
    <div className="combined-usage-controls"><label>{t('combinedUsage.source')}
      <select value={scope} onChange={e => setScope(e.target.value)}>
        <option value="all">{t('codex.sessionUsage.range.all')}</option>
        {labels.map((label,i) => <option key={label} value={i}>{label}</option>)}
      </select></label></div>
    <p className="combined-usage-total">
      {t(partial ? 'combinedUsage.subtotal' : 'combinedUsage.total')}
      <strong>{ready.length ? format(exact) : '—'}</strong>
    </p>
    <div className="combined-scroll"><table>
      <thead><tr><th>{t('combinedUsage.source')}</th><th>{t('combinedUsage.recorded')}</th><th>{t('combinedUsage.estimated')}</th>
        {['input','output','cache','thinking','activity','cost'].map(k => <th key={k}>{t('analysis.'+k)}</th>)}</tr></thead>
      <tbody>{visible.map(({ row, label, i }) => <tr key={label}>
        <th scope="row">{label}</th>
        {row.status === 'fulfilled' ? <>
          <td>{format(row.value.exact)}{row.value.partial && <small>{t('combinedUsage.partial')}</small>}</td>
          <td>{format(row.value.estimated)}</td>
          <td>{format(row.value.input)}</td><td>{format(row.value.output)}</td><td>{format(row.value.cache)}</td>
          <td>{row.value.thinking == null ? '—' : format(row.value.thinking)}</td>
          <td>{format(row.value.count)} {t(i ? 'analysis.turns' : 'analysis.requests')}</td>
          <td>{row.value.cost == null ? '—' : '$'+row.value.cost.toFixed(2)}</td>
        </> : <td colSpan={8}>{t('combinedUsage.unavailable')}</td>}
      </tr>)}</tbody>
    </table></div>
    <p className="combined-note">{t('analysis.countNote')}</p>
    {trend.length > 0 && <CodexUsageTrend points={trend} metrics={['totalTokens']} title={t('analysis.trend')} />}
    {models.length > 0 && <details open><summary>{t('analysis.models')}</summary>
      <div className="combined-scroll"><table><thead><tr>{['model','source','recorded','output','activity'].map(k =>
        <th key={k}>{t(k === 'source' || k === 'recorded' ? 'combinedUsage.'+k : 'analysis.'+k)}</th>)}</tr></thead>
      <tbody>{models.map((m,i) => <tr key={m.label+':'+i}><th>{m.name}</th><td>{m.label}</td>
        <td>{format(m.total)}</td><td>{format(m.output)}</td><td>{format(m.count)}</td></tr>)}</tbody></table></div>
    </details>}
  </div>;
}

function CombinedUsageContent() {
  const { t } = useTranslation();
  const [range, setRange] = useState<CodexSessionUsageRange>('all');
  const [refresh, setRefresh] = useState(0);
  return <div className="combined-usage-body">
    <div className="combined-usage-controls">
      <label>{t('codex.sessionUsage.range.label')}
        <select value={range} onChange={event => setRange(event.target.value as CodexSessionUsageRange)}>
          {ranges.map(value => <option key={value} value={value}>{t('codex.sessionUsage.range.' + value)}</option>)}
        </select>
      </label>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw size={14} /> {t('common.refresh')}
      </button>
    </div>
    <UsageBreakdown key={range + '-' + refresh} range={range} />
    <CombinedUsageSpeed key={'speed-' + range + refresh} range={range} />
  </div>;
}

export function CombinedTokenUsage() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <section className="combined-usage">
    <button type="button" className="btn btn-secondary" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      <ChartNoAxesCombined size={16} /> {t('combinedUsage.title')}
    </button>
    {open && <CombinedUsageContent />}
  </section>;
}

export function CombinedUsagePage() {
  const { t } = useTranslation();
  return <main className="main-content combined-usage">
    <header className="page-heading"><h1>{t('combinedUsage.title')}</h1></header>
    <CombinedUsageContent />
  </main>;
}
