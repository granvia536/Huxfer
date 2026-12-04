import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  FileSpreadsheet,
  LayoutDashboard,
  ListTree,
  Menu,
  PiggyBank,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import type {
  AccountType,
  CategoryKind,
  LedgerResponse,
} from './types/ledger';
import { UploadStatementsPanel } from './components/UploadStatementsPanel';
import { AccountsCoverageSection } from './components/AccountsCoverageSection';
import { MonthlyExpensesView } from './components/MonthlyExpensesView';
import { TransactionsLedgerView } from './components/TransactionsLedgerView';
import { ForecastView } from './components/ForecastView';
import { SavingsInsightsView } from './components/SavingsInsightsView';
import { formatWholeCurrency } from './utils/format';

type NavTab = 'overview' | 'expenses' | 'forecast' | 'ledger' | 'insights';

export default function App() {
  const defaultNextMonth = ((new Date().getMonth() + 1) % 12) + 1;

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [targetMonth, setTargetMonth] = useState<number>(defaultNextMonth);
  const [requestedExpenseMonth, setRequestedExpenseMonth] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | 'all'>('all');
  const [includeTransfers, setIncludeTransfers] = useState<boolean>(false);

  const [data, setData] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [isRecategorizing, setIsRecategorizing] = useState<boolean>(false);
  const [recategorizeError, setRecategorizeError] = useState<string | null>(null);

  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const isNetworkError = (err: unknown): boolean => {
    if (!(err instanceof Error)) return false;
    const msg = err.message.toLowerCase();
    return (
      err.name === 'TypeError' ||
      msg.includes('failed to fetch') ||
      msg.includes('load failed') ||
      msg.includes('networkerror') ||
      msg.includes('network request failed')
    );
  };

  const formatClientError = (err: unknown, fallback: string): string => {
    if (isNetworkError(err)) {
      return 'Could not reach the server (temporary network drop or server waking up). Please tap Analyze again—your queued PDF is still ready.';
    }
    return err instanceof Error && err.message ? err.message : fallback;
  };

  const safeReadJson = async <T,>(res: Response): Promise<T> => {
    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(
        res.status === 504 || res.status === 502 || res.status === 503
          ? 'The server took too long to respond. Please try again in a few seconds.'
          : `Unexpected server response (HTTP ${res.status}). Please retry.`
      );
    }
    if (!res.ok) {
      const errMsg =
        typeof parsed?.error === 'string' && parsed.error
          ? parsed.error
          : `Request failed (HTTP ${res.status}).`;
      throw new Error(errMsg);
    }
    return parsed as T;
  };

  const querySuffix = useCallback(
    (month = targetMonth, accId = selectedAccountId, transfers = includeTransfers) => {
      const params = new URLSearchParams({
        targetMonth: String(month),
        accountId: accId,
        includeTransfers: String(transfers),
      });
      return `?${params.toString()}`;
    },
    [targetMonth, selectedAccountId, includeTransfers]
  );

  const fetchLedger = useCallback(
    async (month = targetMonth, accId = selectedAccountId, transfers = includeTransfers) => {
      try {
        setLoadError(null);
        const res = await fetch(`/api/ledger${querySuffix(month, accId, transfers)}`);
        const json = await safeReadJson<LedgerResponse>(res);
        setData(json);
      } catch (err) {
        setLoadError(formatClientError(err, 'Unable to connect to server.'));
      } finally {
        setLoading(false);
      }
    },
    [querySuffix, targetMonth, selectedAccountId, includeTransfers]
  );

  useEffect(() => {
    fetchLedger();
  }, [fetchLedger]);

  const handleUploadFiles = async (
    items: Array<{ file: File; accountId: string }>,
    overrideMonth?: string,
    parserMode: 'auto' | 'local' = 'auto'
  ): Promise<boolean> => {
    setIsUploading(true);
    setUploadProgress(
      parserMode === 'local'
        ? `Parsing ${items.length} PDF ${items.length === 1 ? 'statement' : 'statements'} locally...`
        : `Uploading ${items.length} PDF ${items.length === 1 ? 'statement' : 'statements'}...`
    );
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const buildFormData = () => {
        const formData = new FormData();
        const fileAccountIds: string[] = [];
        for (const item of items) {
          formData.append('files', item.file);
          fileAccountIds.push(item.accountId);
        }
        formData.append('fileAccountIds', JSON.stringify(fileAccountIds));
        formData.append('parserMode', parserMode);
        if (overrideMonth) {
          formData.append('statementMonth', overrideMonth);
        }
        return formData;
      };

      type UploadStartResponse = {
        jobId?: string;
        status?: string;
        totalFiles?: number;
        currentFile?: string;
        state?: LedgerResponse['state'];
        forecast?: LedgerResponse['forecast'];
        deterministicInsights?: LedgerResponse['deterministicInsights'];
        importedTransactionsCount?: number;
        skippedDuplicatesCount?: number;
        uploadedStatements?: unknown[];
        parserNotices?: string[];
      };

      let startRes: Response | null = null;
      let lastStartErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) {
            setUploadProgress('Reconnecting to server...');
            await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
            await fetch('/api/health').catch(() => null);
          }
          startRes = await fetch(`/api/statements/upload${querySuffix()}`, {
            method: 'POST',
            body: buildFormData(),
          });
          if (startRes.status === 502 || startRes.status === 503 || startRes.status === 504) {
            lastStartErr = new Error(
              'The server is waking up or busy. Retrying upload...'
            );
            continue;
          }
          break;
        } catch (err) {
          lastStartErr = err;
          if (!isNetworkError(err)) throw err;
        }
      }

      if (!startRes) {
        throw lastStartErr ?? new Error('Unable to upload PDF statement.');
      }

      const startJson = await safeReadJson<UploadStartResponse>(startRes);

      let finalPayload = startJson;

      if (startJson.jobId && startJson.status !== 'completed') {
        const deadline = Date.now() + 210_000;
        let consecutivePollFailures = 0;
        let pollAttempt = 0;

        while (Date.now() < deadline) {
          const pollDelayMs = pollAttempt < 3 ? 350 : 900;
          pollAttempt += 1;
          await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
          try {
            const pollRes = await fetch(
              `/api/statements/jobs/${encodeURIComponent(startJson.jobId)}${querySuffix()}`
            );

            if (pollRes.status === 404) {
              throw new Error(
                'The server restarted while processing your PDF. Your file is still queued—please tap Analyze again.'
              );
            }
            if (
              pollRes.status === 502 ||
              pollRes.status === 503 ||
              pollRes.status === 504
            ) {
              consecutivePollFailures += 1;
              if (consecutivePollFailures >= 6) {
                throw new Error(
                  'Lost connection while parsing statement. Please try again.'
                );
              }
              continue;
            }

            const pollJson = await safeReadJson<
              UploadStartResponse & {
                processedFiles?: number;
                statusMessage?: string;
                error?: string;
              }
            >(pollRes);
            consecutivePollFailures = 0;

            if (pollJson.status === 'failed') {
              throw new Error(pollJson.error || 'Failed to process PDF statement.');
            }
            if (pollJson.status === 'completed') {
              finalPayload = pollJson;
              break;
            }
            const doneCount = pollJson.processedFiles ?? 0;
            const total = pollJson.totalFiles ?? items.length;
            setUploadProgress(
              pollJson.statusMessage ||
                `Parsing ${pollJson.currentFile || 'statement'} (${Math.min(doneCount + 1, total)}/${total})...`
            );
          } catch (pollErr) {
            if (isNetworkError(pollErr)) {
              consecutivePollFailures += 1;
              if (consecutivePollFailures < 6) {
                await new Promise((resolve) =>
                  setTimeout(resolve, 1000 * consecutivePollFailures)
                );
                continue;
              }
            }
            throw pollErr;
          }
        }

        if (finalPayload.status !== 'completed') {
          throw new Error('Statement processing timed out. Please try again.');
        }
      }

      if (finalPayload.state && finalPayload.forecast) {
        setData({
          state: finalPayload.state,
          forecast: finalPayload.forecast,
          deterministicInsights: finalPayload.deterministicInsights ?? [],
        });
      } else {
        await fetchLedger();
      }

      const count = Number(finalPayload.importedTransactionsCount) || 0;
      const skipped = Number(finalPayload.skippedDuplicatesCount) || 0;
      const stmtCount = Array.isArray(finalPayload.uploadedStatements)
        ? finalPayload.uploadedStatements.length
        : items.length;
      const notices = Array.isArray(finalPayload.parserNotices)
        ? finalPayload.parserNotices.filter(Boolean)
        : [];
      const noticeText = notices.length > 0 ? ` (${notices[0]})` : '';
      if (count === 0 && skipped > 0) {
        setUploadSuccess(
          `No new transactions added — all ${skipped} ${skipped === 1 ? 'entry was' : 'entries were'} already imported from an earlier upload.`
        );
      } else if (skipped > 0) {
        setUploadSuccess(
          `Processed ${stmtCount} PDF ${stmtCount === 1 ? 'statement' : 'statements'}: added ${count} new transactions and skipped ${skipped} previously imported ${skipped === 1 ? 'entry' : 'entries'}.`
        );
      } else {
        setUploadSuccess(
          `Processed ${stmtCount} PDF ${stmtCount === 1 ? 'statement' : 'statements'} and categorized ${count} transactions.${noticeText}`
        );
      }
      return true;
    } catch (err) {
      setUploadError(formatClientError(err, 'Failed to process PDF statement.'));
      return false;
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const mutateLedger = async (url: string, options: RequestInit) => {
    const res = await fetch(`${url}${querySuffix()}`, options);
    const json = await safeReadJson<LedgerResponse>(res);
    setData(json);
  };

  const handleRunAiAudit = async () => {
    setIsAuditing(true);
    setAuditError(null);
    try {
      await mutateLedger('/api/insights/analyze', { method: 'POST' });
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : 'Savings audit failed.'
      );
    } finally {
      setIsAuditing(false);
    }
  };

  const handleRecategorize = async () => {
    setIsRecategorizing(true);
    setRecategorizeError(null);
    try {
      await mutateLedger('/api/transactions/recategorize', { method: 'POST' });
    } catch (err) {
      setRecategorizeError(
        err instanceof Error ? err.message : 'Unable to re-classify transactions.'
      );
    } finally {
      setIsRecategorizing(false);
    }
  };

  const state = data?.state;
  const forecast = data?.forecast;
  const deterministicInsights = data?.deterministicInsights ?? [];

  const totalSavingsAnnual = useMemo(() => {
    if (!state) return 0;
    const activeAi = state.aiInsights.filter((i) => i.status !== 'dismissed');
    const source = activeAi.length > 0 ? activeAi : deterministicInsights;
    return source.reduce((s, i) => s + i.annualImpact, 0);
  }, [state, deterministicInsights]);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'overview',
      label: 'Overview & Upload',
      icon: <LayoutDashboard className="w-4 h-4" />,
    },
    {
      id: 'expenses',
      label: 'Monthly Expenses',
      icon: <ListTree className="w-4 h-4" />,
    },
    {
      id: 'forecast',
      label: 'Monthly Forecast',
      icon: <BarChart3 className="w-4 h-4" />,
    },
    {
      id: 'ledger',
      label: 'Transactions & Rules',
      icon: <FileSpreadsheet className="w-4 h-4" />,
    },
    {
      id: 'insights',
      label: 'Savings Insights',
      icon: <PiggyBank className="w-4 h-4" />,
    },
  ];

  const activeTitle =
    navItems.find((n) => n.id === activeTab)?.label ?? 'Overview & Upload';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-r border-slate-200 bg-white">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-lg font-display font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Huxfer
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 text-teal-800 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {state && (
          <div className="p-4 border-t border-slate-200 space-y-3">
            <div className="text-xs text-slate-500 space-y-1">
              <div className="flex justify-between">
                <span>Accounts</span>
                <span className="font-mono text-slate-800">{state.accounts.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Statements</span>
                <span className="font-mono text-slate-800">{state.statements.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Transactions</span>
                <span className="font-mono text-slate-800">{state.transactions.length}</span>
              </div>
            </div>

            {state.statements.length > 0 && (
              <div>
                {!confirmReset ? (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Clear Ledger Data
                  </button>
                ) : (
                  <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 space-y-2">
                    <p className="text-xs text-red-900 font-medium">
                      Remove all statements and transactions?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await mutateLedger('/api/ledger/reset', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ clearRules: false }),
                          });
                          setConfirmReset(false);
                        }}
                        className="px-2.5 py-1 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmReset(false)}
                        className="px-2.5 py-1 text-xs text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-display font-bold text-slate-900">
                Huxfer
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="p-4 space-y-1">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg ${
                      active
                        ? 'bg-teal-50 text-teal-800 font-semibold'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">Huxfer</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {activeTitle}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload PDFs
            </button>
          </div>
        </header>

        {/* Mobile Quick Tab Strip */}
        <nav
          aria-label="Mobile sections"
          className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-1.5 overflow-x-auto shrink-0"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-teal-50 text-teal-800 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <main className="flex-1 p-4 sm:p-8 max-w-[1280px] w-full mx-auto space-y-6">
          {loading ? (
            <div className="space-y-4">
              <div className="h-32 bg-white border border-slate-200 rounded-xl animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : loadError ? (
            <div className="p-6 bg-white border border-red-200 rounded-xl text-sm text-red-900">
              <p className="font-semibold">Unable to load ledger</p>
              <p className="mt-1 text-red-700">{loadError}</p>
              <button
                type="button"
                onClick={() => fetchLedger()}
                className="mt-3 px-4 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-md"
              >
                Retry
              </button>
            </div>
          ) : (
            state &&
            forecast && (
              <>
                {activeTab === 'overview' && (
                  <div className="space-y-6">
                    <UploadStatementsPanel
                      accounts={state.accounts}
                      isUploading={isUploading}
                      uploadProgress={uploadProgress}
                      uploadError={uploadError}
                      uploadSuccess={uploadSuccess}
                      onDismissMessages={() => {
                        setUploadError(null);
                        setUploadSuccess(null);
                      }}
                      onUploadFiles={handleUploadFiles}
                    />

                    {/* 4-Column KPI Summary Strip */}
                    <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Monthly Avg Outflow
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount > 0
                            ? formatWholeCurrency(
                                forecast.annualAverageMonthlySpend,
                                state.currency
                              )
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          Across {state.accounts.length} accounts
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Expected {forecast.targetMonthName} Spend
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount > 0
                            ? formatWholeCurrency(
                                forecast.expectedTotalSpend,
                                state.currency
                              )
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          {forecast.monthsUploadedCount > 0
                            ? `${formatWholeCurrency(
                                forecast.recurringTotal,
                                state.currency
                              )} fixed recurring`
                            : 'Awaiting first statement'}
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Potential Annual Savings
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-emerald-700 tabular-nums">
                          {totalSavingsAnnual > 0
                            ? formatWholeCurrency(totalSavingsAnnual, state.currency)
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => setActiveTab('insights')}
                            className="text-teal-700 hover:underline font-medium"
                          >
                            View savings opportunities →
                          </button>
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Year Cycle Progress
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount} / 12 mo
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => setActiveTab('expenses')}
                            className="text-teal-700 hover:underline font-medium"
                          >
                            View monthly expenses →
                          </button>
                        </div>
                      </div>
                    </section>

                    <AccountsCoverageSection
                      accounts={state.accounts}
                      statements={state.statements}
                      transactions={state.transactions}
                      categories={state.categories}
                      calendarProfile={forecast.calendarProfile}
                      currency={state.currency}
                      onUpdateAccount={async (id, updates) => {
                        await mutateLedger(`/api/accounts/${id}`, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(updates),
                        });
                      }}
                      onAddAccount={async (acc) => {
                        await mutateLedger('/api/accounts', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(acc),
                        });
                      }}
                      onDeleteStatement={async (id) => {
                        await mutateLedger(`/api/statements/${id}`, {
                          method: 'DELETE',
                        });
                      }}
                      onReassignStatementAccount={async (stmtId, accId) => {
                        await mutateLedger(`/api/statements/${stmtId}`, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ accountId: accId }),
                        });
                      }}
                      onSelectMonthForForecast={(mIdx) => {
                        setTargetMonth(mIdx);
                        setActiveTab('forecast');
                      }}
                      onSelectMonthForExpenses={(ym) => {
                        setRequestedExpenseMonth(ym);
                        const mNum = Number(ym.slice(5, 7));
                        if (mNum >= 1 && mNum <= 12) setTargetMonth(mNum);
                        setActiveTab('expenses');
                      }}
                    />
                  </div>
                )}

                {activeTab === 'expenses' && (
                  <MonthlyExpensesView
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    currency={state.currency}
                    selectedAccountId={selectedAccountId}
                    includeTransfers={includeTransfers}
                    isRecategorizing={isRecategorizing}
                    recategorizeError={recategorizeError}
                    requestedMonth={requestedExpenseMonth}
                    onSelectAccountId={(id) => setSelectedAccountId(id)}
                    onToggleTransfers={(val) => setIncludeTransfers(val)}
                    onUpdateTransactionCategory={async (
                      txId,
                      category,
                      createRule,
                      applyToMatching,
                      removeRule
                    ) => {
                      await mutateLedger(`/api/transactions/${txId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          category,
                          createRule,
                          applyToMatching,
                          removeRule,
                        }),
                      });
                    }}
                    onAddCategory={async (cat: {
                      name: string;
                      kind: CategoryKind;
                      monthlyBudget: number | null;
                      description: string;
                    }) => {
                      await mutateLedger('/api/categories', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(cat),
                      });
                    }}
                    onRecategorize={handleRecategorize}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}

                {activeTab === 'forecast' && (
                  <ForecastView
                    forecast={forecast}
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    targetMonthIndex={targetMonth}
                    selectedAccountId={selectedAccountId}
                    includeTransfers={includeTransfers}
                    onChangeTargetMonth={(m) => setTargetMonth(m)}
                    onChangeAccountId={(id) => setSelectedAccountId(id)}
                    onToggleTransfers={(val) => setIncludeTransfers(val)}
                    onUpdateTransactionCategory={async (
                      txId,
                      category,
                      createRule,
                      applyToMatching,
                      removeRule
                    ) => {
                      await mutateLedger(`/api/transactions/${txId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          category,
                          createRule,
                          applyToMatching,
                          removeRule,
                        }),
                      });
                    }}
                    onAddCategory={async (cat: {
                      name: string;
                      kind: CategoryKind;
                      monthlyBudget: number | null;
                      description: string;
                    }) => {
                      await mutateLedger('/api/categories', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(cat),
                      });
                    }}
                    onOpenMonthlyExpenses={() => setActiveTab('expenses')}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}

                {activeTab === 'ledger' && (
                  <TransactionsLedgerView
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    merchantRules={state.merchantRules}
                    currency={state.currency}
                    selectedAccountId={selectedAccountId}
                    onSelectAccountId={(id) => setSelectedAccountId(id)}
                    onUpdateTransactionCategory={async (
                      txId,
                      category,
                      createRule,
                      applyToMatching,
                      removeRule
                    ) => {
                      await mutateLedger(`/api/transactions/${txId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          category,
                          createRule,
                          applyToMatching,
                          removeRule,
                        }),
                      });
                    }}
                    onAddCategory={async (cat: {
                      name: string;
                      kind: CategoryKind;
                      monthlyBudget: number | null;
                      description: string;
                    }) => {
                      await mutateLedger('/api/categories', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(cat),
                      });
                    }}
                    onUpdateCategoryBudget={async (id, monthlyBudget) => {
                      await mutateLedger(`/api/categories/${id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ monthlyBudget }),
                      });
                    }}
                    onAddRule={async (rule) => {
                      await mutateLedger('/api/rules', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(rule),
                      });
                    }}
                    onUpdateRule={async (id, updates) => {
                      await mutateLedger(`/api/rules/${id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(updates),
                      });
                    }}
                    onDeleteRule={async (id) => {
                      await mutateLedger(`/api/rules/${id}`, {
                        method: 'DELETE',
                      });
                    }}
                  />
                )}

                {activeTab === 'insights' && (
                  <SavingsInsightsView
                    aiInsights={state.aiInsights}
                    deterministicInsights={deterministicInsights}
                    accounts={state.accounts}
                    selectedAccountId={selectedAccountId}
                    currency={state.currency}
                    hasTransactions={state.transactions.length > 0}
                    lastAiAuditAt={state.lastAiAuditAt}
                    isAuditing={isAuditing}
                    auditError={auditError}
                    onChangeAccountId={(id) => setSelectedAccountId(id)}
                    onRunAiAudit={handleRunAiAudit}
                    onUpdateInsightStatus={async (id, status) => {
                      await mutateLedger(`/api/insights/${id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ status }),
                      });
                    }}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}
              </>
            )
          )}
        </main>
      </div>
    </div>
  );
}
