import React, { useRef, useState } from 'react';
import { FileText, Upload, X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import type { BankAccount } from '../types/ledger';
import { accountTypeLabel } from '../utils/format';

interface QueuedPdf {
  id: string;
  file: File;
  accountId: string; // 'auto' or BankAccount.id
}

interface UploadStatementsPanelProps {
  accounts: BankAccount[];
  isUploading: boolean;
  uploadProgress: string | null;
  uploadError: string | null;
  uploadSuccess: string | null;
  onDismissMessages: () => void;
  onUploadFiles: (
    items: Array<{ file: File; accountId: string }>,
    overrideMonth?: string,
    parserMode?: 'auto' | 'local'
  ) => Promise<boolean>;
}

export const UploadStatementsPanel: React.FC<UploadStatementsPanelProps> = ({
  accounts,
  isUploading,
  uploadProgress,
  uploadError,
  uploadSuccess,
  onDismissMessages,
  onUploadFiles,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [queue, setQueue] = useState<QueuedPdf[]>([]);
  const [overrideMonth, setOverrideMonth] = useState('');
  const [parserMode, setParserMode] = useState<'auto' | 'local'>('local');

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList) return;
    onDismissMessages();
    const pdfs = Array.from(fileList).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfs.length === 0) return;

    // Buffer file bytes into memory right away so mobile content-URI handles never go stale
    const bufferedPdfs = await Promise.all(
      pdfs.slice(0, 12).map(async (file) => {
        try {
          const buf = await file.arrayBuffer();
          return new File([buf], file.name, {
            type: file.type || 'application/pdf',
            lastModified: file.lastModified,
          });
        } catch {
          return file;
        }
      })
    );

    setQueue((prev) => {
      const next = [...prev];
      for (const file of bufferedPdfs) {
        if (next.length >= 12) break;
        const lower = file.name.toLowerCase();
        let guessAccount = 'auto';
        for (const acc of accounts) {
          if (
            (acc.lastFour && lower.includes(acc.lastFour)) ||
            lower.includes(acc.name.toLowerCase().split(' ')[0])
          ) {
            guessAccount = acc.id;
            break;
          }
        }
        next.push({
          id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          accountId: guessAccount,
        });
      }
      return next;
    });
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    addFiles(e.dataTransfer.files);
  };

  const handleSubmit = async () => {
    if (queue.length === 0 || isUploading) return;
    const ok = await onUploadFiles(
      queue.map((q) => ({ file: q.file, accountId: q.accountId })),
      overrideMonth.trim() || undefined,
      parserMode
    );
    if (ok) {
      setQueue([]);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-5">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Upload Monthly Bank Statement PDFs
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Drop statements from your {accounts.length} accounts. Each transaction is extracted and auto-categorized by machine learning while ignoring inter-account transfers in spending totals.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <label
              htmlFor="parser-mode-select"
              className="text-xs font-medium text-slate-600 whitespace-nowrap"
            >
              Parser
            </label>
            <select
              id="parser-mode-select"
              value={parserMode}
              disabled={isUploading}
              onChange={(e) => setParserMode(e.target.value as 'auto' | 'local')}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              <option value="local">Local PDF parser (server required)</option>
              <option value="auto">AI Vision + local fallback (server required)</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-slate-600 whitespace-nowrap">
              Month override
            </label>
            <input
              type="month"
              value={overrideMonth}
              onChange={(e) => setOverrideMonth(e.target.value)}
              aria-label="Override statement month"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            />
          </div>
        </div>
      </div>

      <p className="mb-4 text-xs text-slate-500">
        PDF extraction currently runs on the optional processing server and therefore needs an internet connection. Your imported ledger and all editing, reports, forecasts and backups work offline.
      </p>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`border border-dashed rounded-lg p-6 transition-colors text-center ${
          isDragging
            ? 'border-teal-600 bg-teal-50/40'
            : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="flex flex-col items-center gap-2.5">
          <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-700">
            <Upload className="w-5 h-5" />
          </div>
          <div className="text-sm text-slate-700">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="font-semibold text-teal-700 hover:text-teal-800 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 rounded"
            >
              Choose PDF files
            </button>{' '}
            or drag and drop up to 12 bank statements at once
          </div>
          <p className="text-xs text-slate-500">
            PDF statements up to 20 MB each · Raw PDFs are processed in memory and not stored on disk
          </p>
        </div>
      </div>

      {queue.length > 0 && (
        <div className="mt-5 border-t border-slate-200 pt-4">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-slate-600">
              {queue.length} PDF {queue.length === 1 ? 'statement' : 'statements'} ready to process
            </span>
            <button
              type="button"
              onClick={() => setQueue([])}
              disabled={isUploading}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors"
            >
              Clear queue
            </button>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {queue.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 py-2.5 bg-white first:rounded-t-lg last:rounded-b-lg"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="text-sm font-medium text-slate-900 truncate">
                    {item.file.name}
                  </span>
                  <span className="text-xs font-mono text-slate-400 shrink-0">
                    {(item.file.size / 1024).toFixed(0)} KB
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={item.accountId}
                    disabled={isUploading}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQueue((prev) =>
                        prev.map((q) => (q.id === item.id ? { ...q, accountId: val } : q))
                      );
                    }}
                    aria-label={`Select account for ${item.file.name}`}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-md bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                  >
                    <option value="auto">Auto-detect account</option>
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({accountTypeLabel(acc.accountType)}
                        {acc.lastFour ? ` ••${acc.lastFour}` : ''})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() =>
                      setQueue((prev) => prev.filter((q) => q.id !== item.id))
                    }
                    aria-label={`Remove ${item.file.name}`}
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isUploading}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span className="truncate max-w-[260px]">
                    {uploadProgress || 'Extracting & categorizing PDFs...'}
                  </span>
                </>
              ) : (
                <>
                  Analyze &amp; Categorize {queue.length}{' '}
                  {queue.length === 1 ? 'Statement' : 'Statements'}
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {uploadError && (
        <div
          role="alert"
          className="mt-4 flex items-start justify-between gap-3 p-3.5 rounded-lg border border-red-200 bg-red-50 text-red-900 text-sm"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
            <div className="space-y-2 min-w-0">
              <p>{uploadError}</p>
              {queue.length > 0 && !isUploading && (
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md transition-colors whitespace-nowrap"
                >
                  Retry Now
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissMessages}
            className="text-red-700 hover:text-red-900 shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {uploadSuccess && (
        <div className="mt-4 flex items-start justify-between gap-3 p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-900 text-sm">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
            <span>{uploadSuccess}</span>
          </div>
          <button
            type="button"
            onClick={onDismissMessages}
            className="text-emerald-700 hover:text-emerald-900"
            aria-label="Dismiss message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </section>
  );
};
