import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { formatCodexResetTime, getCodexQuotaWindows, isStandardCodexOAuthAccount, type CodexAccount, type CodexQuota } from '../../types/codex';

import { useCodexAccountStore } from '../../stores/useCodexAccountStore';

interface Report {
  directory_unavailable: boolean;
  rows: { id: string; name: string; plan?: string; quota?: CodexQuota; error?: string }[];
}

interface WorkspaceListProps {
  id: string;
  mask: (s: string) => string;
  onAuthorize: (workspaceId: string) => void;
}

export function WorkspaceList({ id, mask, onAuthorize }: WorkspaceListProps) {
  const { t } = useTranslation();
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    invoke<Report>('codex_workspace_quotas', { accountId: id }).then(
      value => { if (current) setReport(value); },
      () => { if (current) setError(t('workspaceQuotas.failed')); },
    );
    return () => { current = false; };
  }, [id, t]);
  if (!report) return <p role="status">{error || t('common.loading')}</p>;
  return <>
    {report.directory_unavailable && <p role="status">{t('workspaceQuotas.partial')}</p>}
    {report.rows.length ? <div className="combined-scroll"><table>
      <thead><tr>{['space', 'plan', 'quota'].map(k => <th key={k}>{t('workspaceQuotas.' + k)}</th>)}</tr></thead>
      <tbody>{report.rows.map(row => {
        const quota = row.quota;
        const windows = quota && (quota.hourly_window_present || quota.weekly_window_present) ? getCodexQuotaWindows(quota) : [];
        const free = row.plan?.toLowerCase().includes('free');
        const name = free && row.name === row.id ? t('workspaceQuotas.personal') : row.name;
        return <tr key={row.id}><th scope="row">{mask(name)}</th><td>{free ? 'Free' : row.plan || '—'}</td>
          <td>{row.error ? <div>{row.error} <button className="btn btn-secondary btn-sm"
            title={t('workspaceQuotas.chooseSpace')} onClick={() => onAuthorize(row.id)}>
            {t('workspaceQuotas.authorize')}</button></div> : (windows.length ? windows.map(w => <div key={w.id}>
            {w.label} · {w.percentage}% {w.resetTime ? ' · ' + formatCodexResetTime(w.resetTime, t) : ''}
          </div>) : t('workspaceQuotas.noWindow'))}</td></tr>;
      })}</tbody>
    </table></div> : <p>{t('workspaceQuotas.empty')}</p>}
  </>;
}

export function CodexWorkspaceQuotas({ accounts, mask, onLogin }: {
  accounts: CodexAccount[];
  mask: (s: string) => string;
  onLogin: (account?: CodexAccount) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState(0);
  const currentId = useCodexAccountStore(s => s.currentAccount?.id);
  const choices = accounts.filter(isStandardCodexOAuthAccount);
  const id = choices.find(a => a.id === selected)?.id || choices.find(a => a.id === currentId)?.id || choices[0]?.id;
  return <section className="combined-usage">
    <button className="btn btn-secondary" aria-expanded={open} onClick={() => setOpen(!open)}>{t('workspaceQuotas.title')}</button>
    {open && <div className="combined-usage-body">
      {id ? <>
        <div className="combined-usage-controls"><label>{t('workspaceQuotas.login')}
          <select value={id} onChange={e => setSelected(e.target.value)}>
            {choices.map(a => <option key={a.id} value={a.id}>{mask([a.email,a.account_name].filter(Boolean).join(' · '))}</option>)}
          </select></label>
          <button className="btn btn-secondary btn-sm" onClick={() => setRevision(v => v+1)}>{t('common.refresh')}</button></div>
        <WorkspaceList key={[id, revision, choices.length].join(':')} id={id} mask={mask}
          onAuthorize={workspaceId => {
            const login = choices.find(a => a.id === id);
            const bound = choices.find(a => a.account_id === workspaceId && a.email.toLowerCase() === login?.email.toLowerCase());
            onLogin(bound);
          }} />
      </> : <p>{t('workspaceQuotas.signIn')}</p>}
    </div>}
  </section>;
}
