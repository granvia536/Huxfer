import React, { useRef, useState } from 'react';
import { Check, Download, HardDrive, Save, Upload, X } from 'lucide-react';
import type { BackupPreferences } from '../services/localLedger';

interface LocalBackupPanelProps {
  prefs: BackupPreferences;
  hasData: boolean;
  lastLocalSavedAt?: string | null;
  isSavingLocally?: boolean;
  onSaveAllLocally: () => Promise<void>;
  onToggleAutoMonthly: (enabled: boolean) => void;
  onSaveBackupNow: () => void;
  onRestoreBackupFile: (file: File) => Promise<void>;
  compact?: boolean;
}

function formatBackupDate(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatSavedTime(iso: string | null | undefined): string {
  if (!iso) return 'Not saved yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not saved yet';
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const LocalBackupPanel: React.FC<LocalBackupPanelProps> = ({
  prefs,
  hasData,
  lastLocalSavedAt,
  isSavingLocally = false,
  onSaveAllLocally,
  onToggleAutoMonthly,
  onSaveBackupNow,
  onRestoreBackupFile,
  compact = false,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoring, setRestoring] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoring(true);
    try {
      await onRestoreBackupFile(file);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />

      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <HardDrive className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            Local Storage
          </span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {lastLocalSavedAt ? `Saved ${formatSavedTime(lastLocalSavedAt)}` : 'Auto-saved'}
          </span>
        </div>

        <button
          type="button"
          disabled={isSavingLocally}
          onClick={() => void onSaveAllLocally()}
          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors disabled:opacity-50"
        >
          <Save className="w-3 h-3 shrink-0" />
          <span>{isSavingLocally ? 'Saving Locally...' : 'Save All Locally'}</span>
        </button>

        <label className="flex items-center justify-between gap-2 cursor-pointer select-none pt-0.5">
          <span className="text-[11px] text-slate-700 leading-tight">
            Auto-backup monthly
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.autoMonthlyEnabled}
            onClick={() => onToggleAutoMonthly(!prefs.autoMonthlyEnabled)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              prefs.autoMonthlyEnabled ? 'bg-teal-700' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                prefs.autoMonthlyEnabled ? 'translate-x-4.5' : 'translate-x-1'
              }`}
            />
          </button>
        </label>

        {!compact && (
          <p className="text-[11px] text-slate-500 leading-snug">
            Last file backup: {formatBackupDate(prefs.lastBackupAt)}. Downloads a `.json` file once a month so you can copy it to a new phone.
          </p>
        )}

        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={!hasData}
            onClick={onSaveBackupNow}
            className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors disabled:opacity-40"
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            disabled={restoring}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors disabled:opacity-50"
          >
            <Upload className="w-3 h-3 shrink-0" />
            <span>{restoring ? 'Restoring...' : 'Restore'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface BackupModalProps {
  open: boolean;
  prefs: BackupPreferences;
  hasData: boolean;
  lastLocalSavedAt?: string | null;
  isSavingLocally?: boolean;
  stats: {
    accounts: number;
    statements: number;
    transactions: number;
    categories: number;
    rules: number;
  };
  onClose: () => void;
  onSaveAllLocally: () => Promise<void>;
  onToggleAutoMonthly: (enabled: boolean) => void;
  onSaveBackupNow: () => void;
  onRestoreBackupFile: (file: File) => Promise<void>;
}

export const BackupModal: React.FC<BackupModalProps> = ({
  open,
  prefs,
  hasData,
  lastLocalSavedAt,
  isSavingLocally = false,
  stats,
  onClose,
  onSaveAllLocally,
  onToggleAutoMonthly,
  onSaveBackupNow,
  onRestoreBackupFile,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900">
              Device Storage &amp; Backups
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              All your financial data is kept privately on this device. No sign-in or cloud sync.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close backup dialog"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-xl p-3">
          <div>
            <div className="text-sm font-mono font-bold text-slate-900">{stats.statements}</div>
            <div className="text-[11px] text-slate-500">Statements</div>
          </div>
          <div>
            <div className="text-sm font-mono font-bold text-slate-900">{stats.transactions}</div>
            <div className="text-[11px] text-slate-500">Transactions</div>
          </div>
          <div>
            <div className="text-sm font-mono font-bold text-slate-900">{stats.rules}</div>
            <div className="text-[11px] text-slate-500">Saved Rules</div>
          </div>
        </div>

        <LocalBackupPanel
          prefs={prefs}
          hasData={hasData}
          lastLocalSavedAt={lastLocalSavedAt}
          isSavingLocally={isSavingLocally}
          onSaveAllLocally={onSaveAllLocally}
          onToggleAutoMonthly={onToggleAutoMonthly}
          onSaveBackupNow={onSaveBackupNow}
          onRestoreBackupFile={async (file) => {
            await onRestoreBackupFile(file);
            onClose();
          }}
        />

        <div className="flex items-start gap-2 text-[11px] text-slate-600 bg-teal-50/70 border border-teal-100 rounded-lg p-3">
          <Check className="w-3.5 h-3.5 text-teal-700 shrink-0 mt-0.5" />
          <span>
            When upgrading your phone, copy your latest <span className="font-mono">huxfer-backup-*.json</span> file to the new device and tap <strong>Restore</strong> to bring back all {stats.categories} categories, accounts, rules, and transactions.
          </span>
        </div>
      </div>
    </div>
  );
};
