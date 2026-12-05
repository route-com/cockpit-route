import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { buildAccountTransferBundle, importAllAccountsFromTransferJson } from '../services/accountTransferService';
import { getPlatformLabel } from '../utils/platformMeta';

const filters = [{ name: 'JSON', extensions: ['json'] }];

export function DashboardAccountTransfer({ onImported }: { onImported: () => void }) {
  const { t } = useTranslation();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const transfer = async (action: 'export' | 'import') => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setStatus('');
    try {
      if (action === 'export') {
        const path = await save({
          title: t('dashboardTransfer.saveTitle'),
          defaultPath: 'cockpit-accounts-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json',
          filters,
        });
        if (!path) return;
        setStatus(t('dashboardTransfer.exporting'));
        const bundle = await buildAccountTransferBundle('portable');
        if (!bundle.summary.account_count) {
          setStatus(t('dashboardTransfer.empty'));
          return;
        }
        await invoke('save_text_file', { path, content: JSON.stringify(bundle, null, 2), privateExport: true });
        setStatus(t('dashboardTransfer.saved', { count: bundle.summary.account_count }));
      } else {
        const path = await open({ title: t('dashboardTransfer.import'), multiple: false, directory: false, filters });
        if (!path) return;
        setStatus(t('dashboardTransfer.importing'));
        const result = await importAllAccountsFromTransferJson(await readTextFile(path), {
          preserveExisting: true,
          onProgress: p => {
            if (p.current_platform) setStatus(t('dashboardTransfer.progress', { platform: getPlatformLabel(p.current_platform, t) }));
          },
        });
        const existing = result.details.reduce((sum, row) => sum + (row.existing_count ?? 0), 0);
        const failed = result.details.filter(row => row.error || row.unimported_count)
          .map(row => getPlatformLabel(row.platform, t));
        let message = t('dashboardTransfer.restored', { count: result.imported_count, existing });
        if (failed.length) message += ' ' + t('dashboardTransfer.partial', { platforms: failed.join(', ') });
        setStatus(message);
        if (result.imported_count || failed.length) onImported();
      }
    } catch {
      setStatus(t(action === 'export' ? 'dashboardTransfer.saveFailed' : 'dashboardTransfer.openFailed'));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return <>
    <button type="button" className="header-action-btn" disabled={busy} title={t('dashboardTransfer.saveTitle')}
      onClick={() => void transfer('export')}>{t('dashboardTransfer.export')}</button>
    <button type="button" className="header-action-btn" disabled={busy}
      onClick={() => void transfer('import')}>{t('dashboardTransfer.import')}</button>
    {status && <div role="status" className="dashboard-transfer-status">{status}</div>}
  </>;
}
