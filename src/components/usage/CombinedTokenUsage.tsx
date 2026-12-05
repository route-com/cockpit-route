import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react';
import { querySessionUsage, syncSessionUsage } from '../../services/codexInstanceService';
import { syncAntigravityTokenUsage } from '../../services/antigravityTokenUsageService';
import { buildCodexSessionUsageQuery } from '../../utils/codexSessionUsageQuery';
import type { CodexSessionUsageRange } from '../../utils/codexStatsRangePreference';
import './combinedTokenUsage.css';

const ranges: CodexSessionUsageRange[] = ['all', 'today', '7d', '30d', 'month'];

interface Usage {
  exact: number;
  estimated: number;
  partial: boolean;
}

async function loadCodex(range: CodexSessionUsageRange): Promise<Usage> {
  const query = { ...buildCodexSessionUsageQuery(range), includeProjects: false };
  const sync = await syncSessionUsage({ query });
  const report = sync.report ?? await querySessionUsage(query);
  return {
    exact: report.totals.totalTokens,
    estimated: 0,
    partial: report.deferredFiles > 0 || report.lastErrorCount > 0 || sync.errors.length > 0,
  };
}

async function loadAntigravity(range: CodexSessionUsageRange): Promise<Usage> {
  const { summary } = await syncAntigravityTokenUsage(false, { preset: range, pageSize: 1 });
  return {
    exact: summary.kpi.exact.totalTokens,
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

  if (!result) return <p role="status">{t('combinedUsage.loading')}</p>;
  const ready = result.flatMap(row => row.status === 'fulfilled' ? [row.value] : []);
  const partial = ready.length < result.length || ready.some(row => row.partial);
  const format = (n: number) => n.toLocaleString(i18n.language);
  const exact = ready.reduce((sum, row) => sum + row.exact, 0);
  const labels = ['GPT / Codex', 'Antigravity'];
  return <div aria-live="polite">
    <p className="combined-usage-total">
      {t(partial ? 'combinedUsage.subtotal' : 'combinedUsage.total')}
      <strong>{ready.length ? format(exact) : '—'}</strong>
    </p>
    <table>
      <thead><tr><th>{t('combinedUsage.source')}</th><th>{t('combinedUsage.recorded')}</th><th>{t('combinedUsage.estimated')}</th></tr></thead>
      <tbody>{result.map((row, index) => <tr key={labels[index]}>
        <th scope="row">{labels[index]}</th>
        {row.status === 'fulfilled' ? <>
          <td>{format(row.value.exact)}{row.value.partial && <small>{t('combinedUsage.partial')}</small>}</td>
          <td>{format(row.value.estimated)}</td>
        </> : <td colSpan={2}>{t('combinedUsage.unavailable')}</td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function CombinedTokenUsage() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<CodexSessionUsageRange>('all');
  const [refresh, setRefresh] = useState(0);
  return <section className="combined-usage">
    <button type="button" className="btn btn-secondary" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      <ChartNoAxesCombined size={16} /> {t('combinedUsage.title')}
    </button>
    {open && <div className="combined-usage-body">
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
    </div>}
  </section>;
}
