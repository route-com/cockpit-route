import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { querySessionUsageRequests } from '../../services/codexInstanceService';
import { buildCodexSessionUsageQuery } from '../../utils/codexSessionUsageQuery';
import type { CodexSessionUsageRange } from '../../utils/codexStatsRangePreference';

interface Sample { count: number; units: number; durationMs: number; firstMs: number[] }

export function speedStatistics(sample: Sample) {
  const times = sample.firstMs.filter(v => Number.isFinite(v) && v >= 0).sort((a,b) => a-b);
  const mid = Math.floor(times.length / 2);
  return {
    rate: sample.count && sample.durationMs > 0 ? sample.units * 1000 / sample.durationMs : null,
    first: times.length ? (times[mid] + times[Math.floor((times.length-1)/2)]) / 2 : null,
  };
}

async function loadRates(range: CodexSessionUsageRange) {
  const query = buildCodexSessionUsageQuery(range);
  const params = { start: query.fromTimestamp ?? 0, end: query.toTimestamp };
  const gateway = async (): Promise<Sample> => {
    const { rows } = await querySessionUsageRequests(query, null);
    const sample: Sample = { count: 0, units: 0, durationMs: 0, firstMs: [] };
    for (const r of rows) {
      if (r.firstResponseMs != null) sample.firstMs.push(r.firstResponseMs);
      if (r.tokensPerSecond != null && r.outputGenerationMs && r.outputTokens > 0) {
        sample.count++; sample.units += r.outputTokens; sample.durationMs += r.outputGenerationMs;
      }
    }
    return sample;
  };
  return Promise.allSettled([
    invoke<Sample>('combined_usage_speed', { ...params, source: 'codex' }),
    gateway(),
    invoke<Sample>('combined_usage_speed', { ...params, source: 'antigravity' }),
  ]);
}

export function CombinedUsageSpeed({ range }: { range: CodexSessionUsageRange }) {
  const { t, i18n } = useTranslation();
  const [samples, setSamples] = useState<Awaited<ReturnType<typeof loadRates>>>();
  useEffect(() => {
    let active = true;
    void loadRates(range).then(rows => { if (active) setSamples(rows); });
    return () => { active = false; };
  }, [range]);
  const format = (n: number) => n.toLocaleString(i18n.language, { maximumFractionDigits: 1 });
  return <section><h4>{t('analysis.speed')}</h4>
    <p className="combined-note">{t('analysis.speedNote')}</p>
    {samples ? <div className="combined-scroll"><table><thead><tr>
      {['measure','rate','first','coverage'].map(k => <th key={k}>{t('analysis.'+k)}</th>)}
    </tr></thead><tbody>{samples.map((row,i) => {
      const name = t(['analysis.charRate','analysis.codexRate','analysis.agRate'][i]);
      if (row.status === 'rejected') return <tr key={i}><th>{name}</th><td colSpan={3}>{t('combinedUsage.unavailable')}</td></tr>;
      const { rate, first } = speedStatistics(row.value);
      return <tr key={i}><th scope="row">{name}</th><td>{rate == null ? '—' : format(rate) + (i === 0 ? t('analysis.charUnit') : ' tok/s')}</td>
        <td>{first == null ? '—' : format(first) + ' ms'}</td><td>{row.value.count} / {row.value.firstMs.length}</td></tr>;
    })}</tbody></table></div> : <p role="status">{t('common.loading')}</p>}
  </section>;
}
