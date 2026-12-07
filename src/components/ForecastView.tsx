import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Split } from 'lucide-react';
import type {
  BankAccount,
  CategoryDefinition,
  CategoryKind,
  ForecastReport,
  Transaction,
} from '../types/ledger';
import {
  formatCurrency,
  formatWholeCurrency,
  formatYearMonth,
  getTxMonth,
} from '../utils/format';

interface ForecastViewProps {
  forecast: ForecastReport;
  transactions: Transaction[];
  accounts: BankAccount[];
  categories: CategoryDefinition[];
  targetMonthIndex: number;
  selectedAccountId: string | 'all';
  includeTransfers: boolean;
  onChangeTargetMonth: (month: number) => void;
  onChangeAccountId: (id: string | 'all') => void;
  onToggleTransfers: (val: boolean) => void;
  onUpdateTransactionCategory: (
    txId: string,
    category: string,
    createRule: boolean,
    applyToMatching: boolean,
    removeRule?: boolean
  ) => Promise<void>;
  onSplitTransaction: (tx: Transaction) => void;
  onAddCategory: (cat: {
    name: string;
    kind: CategoryKind;
    monthlyBudget: number | null;
    description: string;
  }) => Promise<void>;
  onOpenMonthlyExpenses: () => void;
  onGoToUpload: () => void;
}

const NEW_CAT_SENTINEL = '__add_new_category__';

export const ForecastView: React.FC<ForecastViewProps> = ({
  forecast,
  transactions,
  accounts,
  categories,
  targetMonthIndex,
  selectedAccountId,
  includeTransfers,
  onChangeTargetMonth,
  onChangeAccountId,
  onToggleTransfers,
  onUpdateTransactionCategory,
  onSplitTransaction,
  onAddCategory,
  onOpenMonthlyExpenses,
  onGoToUpload,
}) => {
  const [hoveredMonth, setHoveredMonth] = useState<number | null>(null);
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({});
  const [showNotedTransfers, setShowNotedTransfers] = useState(false);
  const [showZeroCategories, setShowZeroCategories] = useState(false);
  const [showAllMonthsByCategory, setShowAllMonthsByCategory] = useState<
    Record<string, boolean>
  >({});
  const [updatingTxId, setUpdatingTxId] = useState<string | null>(null);
  const [rulePrompt, setRulePrompt] = useState<{
    txId: string;
    merchant: string;
    category: string;
  } | null>(null);

  // Top "+ New Category" form state
  const [showAddCat, setShowAddCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatKind, setNewCatKind] = useState<CategoryKind>('discretionary');
  const [newCatBudget, setNewCatBudget] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [catFormError, setCatFormError] = useState<string | null>(null);
  const [savingCat, setSavingCat] = useState(false);

  // Quick-add category directly from an individual transaction dropdown
  const [inlineNewCatTxId, setInlineNewCatTxId] = useState<string | null>(null);
  const [inlineCatName, setInlineCatName] = useState('');
  const [inlineCatError, setInlineCatError] = useState<string | null>(null);

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.name])),
    [accounts]
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.name, c])),
    [categories]
  );

  const maxChartVal = useMemo(() => {
    const vals = forecast.calendarProfile.flatMap((p) => [
      p.actualSpend ?? 0,
      p.projectedSpend,
    ]);
    return Math.max(100, ...vals) * 1.12;
  }, [forecast.calendarProfile]);

  const inspectedMonth = useMemo(() => {
    const idx = hoveredMonth ?? targetMonthIndex;
    return forecast.calendarProfile[idx - 1] ?? forecast.calendarProfile[0];
  }, [forecast.calendarProfile, hoveredMonth, targetMonthIndex]);

  // Scoped debit transactions grouped by category and actual calendar month (excluding transfers/debts)
  const categoryEntriesMap = useMemo(() => {
    const byCategory = new Map<
      string,
      {
        monthEntries: Transaction[];
        allEntries: Transaction[];
      }
    >();

    const scopedDebits = transactions
      .filter((t) => {
        if (t.type !== 'debit') return false;
        if (selectedAccountId !== 'all' && t.accountId !== selectedAccountId) {
          return false;
        }
        const cat = categoryMap.get(t.category);
        if (cat?.kind === 'income' || cat?.kind === 'transfer') return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    for (const tx of scopedDebits) {
      const bucket = byCategory.get(tx.category) ?? {
        monthEntries: [],
        allEntries: [],
      };
      bucket.allEntries.push(tx);
      const txMonthNum = Number(getTxMonth(tx).slice(5, 7));
      if (txMonthNum === targetMonthIndex) {
        bucket.monthEntries.push(tx);
      }
      byCategory.set(tx.category, bucket);
    }

    return byCategory;
  }, [
    transactions,
    selectedAccountId,
    categoryMap,
    targetMonthIndex,
  ]);

  const toggleCategory = (catName: string) => {
    setExpandedCategories((prev) => ({
      ...prev,
      [catName]: !prev[catName],
    }));
  };

  const handleCategoryChange = async (tx: Transaction, nextCat: string) => {
    if (nextCat === NEW_CAT_SENTINEL) {
      setInlineNewCatTxId(tx.id);
      setInlineCatName('');
      setInlineCatError(null);
      return;
    }
    if (tx.category === nextCat) return;
    setUpdatingTxId(tx.id);
    try {
      await onUpdateTransactionCategory(tx.id, nextCat, true, true);
      setRulePrompt({ txId: tx.id, merchant: tx.merchant, category: nextCat });
    } finally {
      setUpdatingTxId(null);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCatName.trim();
    if (!clean) return;
    setSavingCat(true);
    setCatFormError(null);
    try {
      const parsedBudget = newCatBudget.trim() ? Number(newCatBudget) : null;
      await onAddCategory({
        name: clean,
        kind: newCatKind,
        monthlyBudget:
          parsedBudget !== null && Number.isFinite(parsedBudget) && parsedBudget >= 0
            ? parsedBudget
            : null,
        description: newCatDesc.trim(),
      });
      setNewCatName('');
      setNewCatBudget('');
      setNewCatDesc('');
      setShowAddCat(false);
    } catch (err) {
      setCatFormError(
        err instanceof Error ? err.message : 'Unable to add category.'
      );
    } finally {
      setSavingCat(false);
    }
  };

  const handleInlineCreateAndAssign = async (tx: Transaction) => {
    const clean = inlineCatName.trim();
    if (!clean) return;
    setUpdatingTxId(tx.id);
    setInlineCatError(null);
    try {
      const existing = categories.find(
        (c) => c.name.toLowerCase() === clean.toLowerCase()
      );
      let targetName = existing?.name;
      if (!targetName) {
        await onAddCategory({
          name: clean,
          kind: 'discretionary',
          monthlyBudget: null,
          description: `Custom category for ${tx.merchant}`,
        });
        targetName = clean;
      }
      await onUpdateTransactionCategory(tx.id, targetName, true, true);
      setInlineNewCatTxId(null);
      setInlineCatName('');
      setRulePrompt({ txId: tx.id, merchant: tx.merchant, category: targetName });
    } catch (err) {
      setInlineCatError(
        err instanceof Error ? err.message : 'Could not create category.'
      );
    } finally {
      setUpdatingTxId(null);
    }
  };

  const renderCategorySelect = (tx: Transaction, compact = false) => {
    const isCreatingInline = inlineNewCatTxId === tx.id;
    return (
      <div className="space-y-1.5">
        <select
          value={isCreatingInline ? NEW_CAT_SENTINEL : tx.category}
          disabled={updatingTxId === tx.id}
          onChange={(e) => handleCategoryChange(tx, e.target.value)}
          aria-label={`Change category for ${tx.merchant}`}
          className={`${
            compact ? 'w-full max-w-[220px] px-2.5 py-1.5' : 'px-2 py-1'
          } text-xs border border-slate-200 rounded bg-white text-slate-800 disabled:opacity-50`}
        >
          {categories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
          <option value={NEW_CAT_SENTINEL}>+ Add new category...</option>
        </select>

        {isCreatingInline && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <input
              type="text"
              value={inlineCatName}
              onChange={(e) => setInlineCatName(e.target.value)}
              placeholder="New category name"
              autoFocus
              className="px-2 py-1 text-xs border border-teal-500 rounded bg-white text-slate-900 w-36"
            />
            <button
              type="button"
              disabled={!inlineCatName.trim() || updatingTxId === tx.id}
              onClick={() => handleInlineCreateAndAssign(tx)}
              className="px-2.5 py-1 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded whitespace-nowrap"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setInlineNewCatTxId(null);
                setInlineCatName('');
                setInlineCatError(null);
              }}
              className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
            {inlineCatError && (
              <span className="w-full text-[11px] text-red-600">
                {inlineCatError}
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const targetCalendarPoint = forecast.calendarProfile[targetMonthIndex - 1];
  const hasRecordedMonthData = Boolean(targetCalendarPoint?.hasStatement);

  const notedTransfers = useMemo(() => {
    const allScoped = transactions
      .filter((t) => {
        if (selectedAccountId !== 'all' && t.accountId !== selectedAccountId) {
          return false;
        }
        return categoryMap.get(t.category)?.kind === 'transfer';
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    const monthScoped = allScoped.filter(
      (t) => Number(getTxMonth(t).slice(5, 7)) === targetMonthIndex
    );
    const entries = hasRecordedMonthData ? monthScoped : allScoped;
    const totalAmount =
      Math.round(entries.reduce((s, t) => s + t.amount, 0) * 100) / 100;
    return { entries, totalAmount };
  }, [
    transactions,
    selectedAccountId,
    categoryMap,
    targetMonthIndex,
    hasRecordedMonthData,
  ]);

  const {
    visibleBreakdown,
    hiddenZeroCount,
    totalDisplayedSpend,
    totalDisplayedEntries,
    totalRecurringSum,
    totalVariableSum,
    totalExpectedSum,
    totalActualSum,
  } = useMemo(() => {
    const enriched = forecast.categoryBreakdown.map((row) => {
      const bucket = categoryEntriesMap.get(row.category);
      const monthEntryCount = bucket?.monthEntries.length ?? 0;
      const entryCount = hasRecordedMonthData
        ? monthEntryCount
        : bucket?.allEntries.length ?? 0;
      const displayAmount =
        hasRecordedMonthData && row.historicalSameMonth !== null
          ? row.historicalSameMonth
          : row.expectedAmount;
      return { row, entryCount, displayAmount };
    });

    const filtered = enriched.filter((item) => {
      if (showZeroCategories) return true;
      if (hasRecordedMonthData) {
        return (
          item.displayAmount > 0 ||
          item.entryCount > 0 ||
          item.row.expectedAmount > 0
        );
      }
      return item.row.expectedAmount > 0 || item.entryCount > 0;
    });

    const sorted = hasRecordedMonthData
      ? [...filtered].sort(
          (a, b) =>
            b.displayAmount - a.displayAmount ||
            b.row.expectedAmount - a.row.expectedAmount
        )
      : filtered;

    return {
      visibleBreakdown: sorted,
      hiddenZeroCount: Math.max(0, enriched.length - filtered.length),
      totalDisplayedSpend: sorted.reduce((s, item) => s + item.displayAmount, 0),
      totalDisplayedEntries: sorted.reduce((s, item) => s + item.entryCount, 0),
      totalRecurringSum: sorted.reduce(
        (s, item) => s + item.row.recurringPortion,
        0
      ),
      totalVariableSum: sorted.reduce(
        (s, item) => s + item.row.variablePortion,
        0
      ),
      totalExpectedSum: sorted.reduce(
        (s, item) => s + item.row.expectedAmount,
        0
      ),
      totalActualSum: sorted.reduce(
        (s, item) => s + (item.row.historicalSameMonth ?? 0),
        0
      ),
    };
  }, [
    forecast.categoryBreakdown,
    categoryEntriesMap,
    hasRecordedMonthData,
    showZeroCategories,
  ]);

  const renderCategoryDrilldown = (categoryName: string) => {
    const bucket = categoryEntriesMap.get(categoryName);
    const allEntries = bucket?.allEntries ?? [];
    const monthEntries = bucket?.monthEntries ?? [];
    const forceAll = Boolean(showAllMonthsByCategory[categoryName]);
    const visibleEntries =
      hasRecordedMonthData && !forceAll ? monthEntries : allEntries;

    if (allEntries.length === 0) {
      return (
        <div className="px-4 py-4 text-xs text-slate-500 bg-slate-50/70">
          No individual debit entries recorded in {categoryName} for this account filter.
        </div>
      );
    }

    if (hasRecordedMonthData && monthEntries.length === 0 && !forceAll) {
      const otherTotal = allEntries.reduce((sum, t) => sum + t.amount, 0);
      return (
        <div className="px-4 sm:px-6 py-4 bg-slate-50/80 border-t border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
          <span>
            No entries recorded in {forecast.targetMonthName} for {categoryName} ({allEntries.length}{' '}
            {allEntries.length === 1 ? 'entry' : 'entries'} in other months totaling{' '}
            <span className="font-mono font-medium text-slate-800 tabular-nums">
              {formatCurrency(otherTotal, forecast.currency)}
            </span>
            ).
          </span>
          <button
            type="button"
            onClick={() =>
              setShowAllMonthsByCategory((prev) => ({
                ...prev,
                [categoryName]: true,
              }))
            }
            className="self-start sm:self-auto font-semibold text-teal-700 hover:underline whitespace-nowrap"
          >
            View entries from other months →
          </button>
        </div>
      );
    }

    const totalVisible = visibleEntries.reduce((sum, t) => sum + t.amount, 0);

    return (
      <div className="bg-slate-50/80 border-t border-slate-200/80 px-4 sm:px-6 py-3.5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="text-slate-600">
            {hasRecordedMonthData && !forceAll ? (
              <>
                {visibleEntries.length}{' '}
                {visibleEntries.length === 1 ? 'entry' : 'entries'} in{' '}
                {forecast.targetMonthName} · Total:{' '}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(totalVisible, forecast.currency)}
                </span>
              </>
            ) : (
              <>
                {visibleEntries.length}{' '}
                {visibleEntries.length === 1 ? 'entry' : 'entries'} across uploaded months · Combined total:{' '}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(totalVisible, forecast.currency)}
                </span>
              </>
            )}
          </div>

          {hasRecordedMonthData && allEntries.length > monthEntries.length && (
            <button
              type="button"
              onClick={() =>
                setShowAllMonthsByCategory((prev) => ({
                  ...prev,
                  [categoryName]: !prev[categoryName],
                }))
              }
              className="self-start sm:self-auto text-xs font-semibold text-teal-700 hover:text-teal-900 hover:underline whitespace-nowrap"
            >
              {forceAll
                ? `Show only ${forecast.targetMonthName} (${monthEntries.length})`
                : `Show all uploaded months (${allEntries.length})`}
            </button>
          )}
        </div>

        {/* Mobile Stacked Entry Cards */}
        <div className="md:hidden divide-y divide-slate-200/80 bg-white border border-slate-200 rounded-lg">
          {visibleEntries.map((tx) => (
            <div key={tx.id} className="p-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-slate-900 break-words">
                      {tx.merchant}
                    </span>
                    {tx.splitGroupId && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded">
                        Split
                      </span>
                    )}
                  </div>
                  {tx.notes && (
                    <div className="text-[11px] text-teal-700 truncate">
                      {tx.notes}
                    </div>
                  )}
                  {tx.rawDescription && tx.rawDescription !== tx.merchant && (
                    <div className="text-[11px] font-mono text-slate-400 truncate">
                      {tx.rawDescription}
                    </div>
                  )}
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                    {tx.date} · {accountMap.get(tx.accountId) || 'Account'}
                  </div>
                </div>
                <div className="text-sm font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums shrink-0">
                  {formatCurrency(tx.amount, forecast.currency)}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onSplitTransaction(tx)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-slate-50 hover:bg-teal-50 hover:text-teal-800 border border-slate-200 hover:border-teal-200 rounded-md whitespace-nowrap shrink-0"
                >
                  <Split className="w-3 h-3" />
                  <span>{tx.splitGroupId ? 'Edit split' : 'Split'}</span>
                </button>
                {renderCategorySelect(tx, true)}
              </div>
            </div>
          ))}
        </div>

        {/* Desktop Itemized Table */}
        <div className="hidden md:block overflow-x-auto bg-white border border-slate-200 rounded-lg px-4 py-1">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="text-xs font-medium text-slate-500 border-b border-slate-200/80">
                <th className="py-2 pr-4">Date</th>
                <th className="py-2 pr-4">Merchant &amp; Description</th>
                <th className="py-2 pr-4">Month</th>
                <th className="py-2 pr-4">Account</th>
                <th className="py-2 pr-4">Edit Category</th>
                <th className="py-2 pr-3 text-right">Amount</th>
                <th className="py-2 text-right">Split</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {visibleEntries.map((tx) => (
                <tr key={tx.id} className="hover:bg-slate-50/70">
                  <td className="py-2 pr-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                    {tx.date}
                  </td>
                  <td className="py-2 pr-4 max-w-[320px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-slate-900 truncate">
                        {tx.merchant}
                      </span>
                      {tx.splitGroupId && (
                        <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded shrink-0">
                          Split
                        </span>
                      )}
                    </div>
                    {tx.notes && (
                      <div className="text-[11px] text-teal-700 truncate">
                        {tx.notes}
                      </div>
                    )}
                    {tx.rawDescription && tx.rawDescription !== tx.merchant && (
                      <div className="text-[11px] font-mono text-slate-400 truncate">
                        {tx.rawDescription}
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-4 font-mono text-slate-500 whitespace-nowrap">
                    {formatYearMonth(getTxMonth(tx))}
                  </td>
                  <td className="py-2 pr-4 text-slate-600 whitespace-nowrap">
                    {accountMap.get(tx.accountId) || 'Account'}
                  </td>
                  <td className="py-2 pr-4">{renderCategorySelect(tx, false)}</td>
                  <td className="py-2 pr-3 text-right font-mono font-medium text-slate-900 whitespace-nowrap tabular-nums">
                    {formatCurrency(tx.amount, forecast.currency)}
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onSplitTransaction(tx)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-teal-800 hover:bg-teal-50 border border-slate-200 hover:border-teal-200 bg-white rounded transition-colors"
                    >
                      <Split className="w-3 h-3" />
                      <span>{tx.splitGroupId ? 'Edit split' : 'Split'}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const hasData = forecast.monthsUploadedCount > 0;

  return (
    <div className="space-y-6">
      {/* Toolbar: Month Selector + Account Scope + Transfers Toggle */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {forecast.calendarProfile.map((m) => {
              const active = m.monthIndex === targetMonthIndex;
              return (
                <button
                  key={m.monthIndex}
                  type="button"
                  onClick={() => onChangeTargetMonth(m.monthIndex)}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : m.hasStatement
                        ? 'text-slate-700 hover:text-slate-900'
                        : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {m.monthShort}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <select
              value={selectedAccountId}
              onChange={(e) => onChangeAccountId(e.target.value)}
              aria-label="Forecast account scope"
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All {accounts.length} Accounts Combined</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>

            <span className="text-xs text-slate-500">
              Transfers &amp; debts noted separately (excluded from totals)
            </span>
          </div>
        </div>
      </section>

      {!hasData ? (
        <section className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <h2 className="text-lg font-semibold text-slate-900">
            Upload statements to generate your {forecast.targetMonthName} forecast
          </h2>
          <p className="text-sm text-slate-600 max-w-lg mx-auto mt-1.5">
            Once you upload monthly bank statement PDFs across your accounts, Huxfer models your fixed recurring bills, seasonal month-by-month shifts, and expected category spend.
          </p>
          <button
            type="button"
            onClick={onGoToUpload}
            className="mt-5 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
          >
            Upload First Statement
          </button>
        </section>
      ) : (
        <>
          {/* Dominant Forecast Focal Summary */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-6 border-b border-slate-100">
              <div>
                <p className="text-xs font-medium text-slate-500">
                  Expected Monthly Outflow · {forecast.targetMonthName} ·{' '}
                  {selectedAccountId === 'all'
                    ? `All ${accounts.length} Accounts`
                    : accountMap.get(selectedAccountId)}
                </p>
                <div className="mt-2 flex items-baseline gap-4 flex-wrap">
                  <span className="text-3xl sm:text-4xl font-display font-bold text-slate-900 font-mono tabular-nums tracking-tight">
                    {formatCurrency(forecast.expectedTotalSpend, forecast.currency)}
                  </span>
                  <span className="text-sm font-mono text-slate-500 tabular-nums">
                    Expected range: {formatWholeCurrency(forecast.lowEstimate, forecast.currency)} –{' '}
                    {formatWholeCurrency(forecast.highEstimate, forecast.currency)}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-2">
                  Based on {forecast.monthsUploadedCount} uploaded{' '}
                  {forecast.monthsUploadedCount === 1 ? 'month' : 'months'} of statement history
                  {forecast.monthsUploadedCount < 12
                    ? ' · Uploading a full 12-month cycle refines seasonal accuracy.'
                    : ' · Full annual seasonal cycle active.'}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3 sm:gap-6 shrink-0">
                <div>
                  <div className="text-xs text-slate-500">Fixed Recurring</div>
                  <div className="mt-1 text-base sm:text-lg font-mono font-semibold text-slate-900 tabular-nums">
                    {formatWholeCurrency(forecast.recurringTotal, forecast.currency)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Variable</div>
                  <div className="mt-1 text-base sm:text-lg font-mono font-semibold text-slate-900 tabular-nums">
                    {formatWholeCurrency(forecast.variableTotal, forecast.currency)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">
                    Actual {forecast.calendarProfile[targetMonthIndex - 1]?.monthShort}
                  </div>
                  <div className="mt-1 text-base sm:text-lg font-mono font-semibold text-teal-700 tabular-nums">
                    {forecast.sameMonthPriorActual !== null
                      ? formatWholeCurrency(forecast.sameMonthPriorActual, forecast.currency)
                      : 'No data'}
                  </div>
                </div>
              </div>
            </div>

            {/* 12-Month SVG Bar & Projection Trajectory */}
            <div className="pt-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    12-Month Spending Trajectory &amp; Seasonal Profile
                  </h3>
                  <p className="text-xs text-slate-500">
                    {inspectedMonth.monthFull}:{' '}
                    <span className="font-mono text-slate-800">
                      Projected {formatCurrency(inspectedMonth.projectedSpend, forecast.currency)}
                    </span>
                    {inspectedMonth.actualSpend !== null && (
                      <span className="font-mono text-teal-700">
                        {' '}
                        · Actual {formatCurrency(inspectedMonth.actualSpend, forecast.currency)} (
                        {inspectedMonth.actualYearMonth})
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-teal-600" />
                    Recorded Actual
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-300" />
                    Projected Expected
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-4 border-t border-dashed border-slate-500" />
                    Fixed Baseline
                  </span>
                </div>
              </div>

              <div className="w-full min-w-0 overflow-hidden">
                <svg
                  viewBox="0 0 760 220"
                  className="block w-full min-w-0 h-56 select-none"
                  role="img"
                  aria-label="12-month actual vs projected spending bar chart"
                >
                  {/* Gridlines */}
                  {[0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = 185 - ratio * 155;
                    return (
                      <g key={ratio}>
                        <line
                          x1={48}
                          y1={y}
                          x2={748}
                          y2={y}
                          stroke="#E2E8F0"
                          strokeWidth="1"
                        />
                        <text
                          x={42}
                          y={y + 4}
                          textAnchor="end"
                          className="fill-slate-400 text-[10px] font-mono"
                        >
                          {Math.round(maxChartVal * ratio)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Recurring Baseline Dashed Line */}
                  {forecast.recurringTotal > 0 && (
                    <line
                      x1={48}
                      y1={185 - (forecast.recurringTotal / maxChartVal) * 155}
                      x2={748}
                      y2={185 - (forecast.recurringTotal / maxChartVal) * 155}
                      stroke="#475569"
                      strokeWidth="1.2"
                      strokeDasharray="4 4"
                    />
                  )}

                  {/* Month Bars */}
                  {forecast.calendarProfile.map((point, idx) => {
                    const slotWidth = 700 / 12;
                    const xCenter = 48 + idx * slotWidth + slotWidth / 2;
                    const isTarget = point.monthIndex === targetMonthIndex;
                    const projH = Math.max(
                      2,
                      (point.projectedSpend / maxChartVal) * 155
                    );
                    const actH =
                      point.actualSpend !== null
                        ? Math.max(2, (point.actualSpend / maxChartVal) * 155)
                        : 0;

                    return (
                      <g
                        key={point.monthIndex}
                        onMouseEnter={() => setHoveredMonth(point.monthIndex)}
                        onMouseLeave={() => setHoveredMonth(null)}
                        onClick={() => onChangeTargetMonth(point.monthIndex)}
                        className="cursor-pointer"
                      >
                        {isTarget && (
                          <rect
                            x={xCenter - 24}
                            y={18}
                            width={48}
                            height={172}
                            rx={6}
                            fill="#F1F5F9"
                          />
                        )}

                        {/* Projected bar */}
                        <rect
                          x={point.actualSpend !== null ? xCenter + 1 : xCenter - 11}
                          y={185 - projH}
                          width={point.actualSpend !== null ? 14 : 22}
                          height={projH}
                          rx={3}
                          fill={isTarget ? '#94A3B8' : '#CBD5E1'}
                        />

                        {/* Actual bar */}
                        {point.actualSpend !== null && (
                          <rect
                            x={xCenter - 15}
                            y={185 - actH}
                            width={14}
                            height={actH}
                            rx={3}
                            fill={isTarget ? '#0F766E' : '#0D9488'}
                          />
                        )}

                        <text
                          x={xCenter}
                          y={204}
                          textAnchor="middle"
                          className={`text-[11px] font-sans ${
                            isTarget
                              ? 'fill-slate-900 font-semibold'
                              : 'fill-slate-500'
                          }`}
                        >
                          {point.monthShort}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          </section>

          {rulePrompt && (
            <div className="p-3.5 rounded-xl border border-teal-200 bg-teal-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-slate-800">
                Saved in Company Rules database:{' '}
                <strong className="font-semibold">{rulePrompt.merchant}</strong> will always be placed in{' '}
                <strong className="font-semibold">{rulePrompt.category}</strong> (applied to matching entries &amp; future uploads).
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRulePrompt(null)}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
                >
                  OK
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await onUpdateTransactionCategory(
                      rulePrompt.txId,
                      rulePrompt.category,
                      false,
                      false,
                      true
                    );
                    setRulePrompt(null);
                  }}
                  className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  Only this item (don&apos;t save rule)
                </button>
              </div>
            </div>
          )}

          {/* Interactive Expandable Category Breakdown */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 sm:p-6 border-b border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    Expected {forecast.targetMonthName} Spend by Category
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Tap any category to see its entries and edit any misclassified item, or add a new category.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  {hiddenZeroCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowZeroCategories(true)}
                      className="text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap"
                    >
                      Show {hiddenZeroCount} empty
                    </button>
                  )}
                  {showZeroCategories && (
                    <button
                      type="button"
                      onClick={() => setShowZeroCategories(false)}
                      className="text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap"
                    >
                      Hide empty
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddCat((v) => !v);
                      setCatFormError(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New Category
                  </button>
                  <button
                    type="button"
                    onClick={onOpenMonthlyExpenses}
                    className="text-xs font-semibold text-teal-700 hover:underline whitespace-nowrap"
                  >
                    Monthly Expenses →
                  </button>
                </div>
              </div>

              {showAddCat && (
                <form
                  onSubmit={handleCreateCategory}
                  className="p-4 rounded-lg border border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Category Name
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g., Pet Care, Parking, Gym"
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Kind
                    </label>
                    <select
                      value={newCatKind}
                      onChange={(e) => setNewCatKind(e.target.value as CategoryKind)}
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                    >
                      <option value="essential">Essential</option>
                      <option value="discretionary">Discretionary</option>
                      <option value="transfer">Transfer / Debt</option>
                      <option value="income">Income</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Monthly Budget (optional)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="10"
                      placeholder="No cap"
                      value={newCatBudget}
                      onChange={(e) => setNewCatBudget(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-md bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      What belongs here (for ML)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g., Vet, pet store"
                      value={newCatDesc}
                      onChange={(e) => setNewCatDesc(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                    />
                  </div>
                  <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2">
                    {catFormError ? (
                      <span className="text-xs text-red-600">{catFormError}</span>
                    ) : (
                      <span className="text-xs text-slate-500">
                        New categories immediately appear in every dropdown and future PDF upload.
                      </span>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={savingCat || !newCatName.trim()}
                        className="px-4 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md whitespace-nowrap"
                      >
                        {savingCat ? 'Saving...' : 'Create Category'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddCat(false)}
                        className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>

            {/* Mobile Interactive Category List (zero horizontal clipping) */}
            <div className="md:hidden divide-y divide-slate-200">
              {visibleBreakdown.map(({ row, entryCount, displayAmount }) => {
                const isExpanded = Boolean(expandedCategories[row.category]);
                const shareBase =
                  hasRecordedMonthData && totalDisplayedSpend > 0
                    ? totalDisplayedSpend
                    : forecast.expectedTotalSpend;
                const sharePct =
                  shareBase > 0 ? (displayAmount / shareBase) * 100 : 0;
                const overBudget =
                  row.budgetTarget !== null &&
                  displayAmount > row.budgetTarget;

                return (
                  <div key={row.category}>
                    <button
                      type="button"
                      onClick={() => toggleCategory(row.category)}
                      aria-expanded={isExpanded}
                      className="w-full px-4 py-3.5 text-left hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span
                            className="w-2.5 h-2.5 rounded-sm shrink-0"
                            style={{ backgroundColor: row.color }}
                          />
                          <span className="font-medium text-sm text-slate-900 truncate">
                            {row.category}
                          </span>
                          <span className="text-xs font-mono text-slate-400 shrink-0 tabular-nums">
                            · {entryCount}
                          </span>
                        </div>
                        <span className="text-sm font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums shrink-0">
                          {formatCurrency(displayAmount, forecast.currency)}
                        </span>
                      </div>

                      <div className="mt-2 pl-6 flex items-center gap-3">
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.min(100, Math.max(2, sharePct))}%`,
                              backgroundColor: row.color,
                            }}
                          />
                        </div>
                        <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                          {Math.round(sharePct)}%
                        </span>
                      </div>

                      <div className="mt-1.5 pl-6 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                        {hasRecordedMonthData &&
                          row.historicalSameMonth !== null &&
                          Math.abs(row.expectedAmount - row.historicalSameMonth) >= 0.01 && (
                            <span className="text-teal-700 font-medium">
                              Forecast: {formatCurrency(row.expectedAmount, forecast.currency)}
                            </span>
                          )}
                        <span>
                          Rec {formatCurrency(row.recurringPortion, forecast.currency)}
                        </span>
                        <span>
                          Var {formatCurrency(row.variablePortion, forecast.currency)}
                        </span>
                        {row.budgetTarget !== null && (
                          <span
                            className={
                              overBudget ? 'text-red-600 font-semibold' : 'text-emerald-700'
                            }
                          >
                            Budget {formatWholeCurrency(row.budgetTarget, forecast.currency)}
                            {overBudget ? ' (Over)' : ''}
                          </span>
                        )}
                      </div>
                    </button>

                    {isExpanded && renderCategoryDrilldown(row.category)}
                  </div>
                );
              })}

              {/* Mobile Category Total Footer */}
              <div className="px-4 py-3.5 bg-slate-50 flex items-center justify-between gap-3">
                <div className="text-xs font-semibold text-slate-800">
                  Total · {forecast.targetMonthName}{' '}
                  <span className="font-mono font-normal text-slate-500 tabular-nums">
                    ({totalDisplayedEntries}{' '}
                    {totalDisplayedEntries === 1 ? 'entry' : 'entries'})
                  </span>
                </div>
                <span className="text-base font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                  {formatCurrency(totalDisplayedSpend, forecast.currency)}
                </span>
              </div>
            </div>

            {/* Desktop Expandable Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-3 pl-6 pr-4">Category</th>
                    <th className="py-3 pr-4 w-44">Share of Month</th>
                    <th className="py-3 pr-4 text-right">Recurring</th>
                    <th className="py-3 pr-4 text-right">Variable</th>
                    <th className="py-3 pr-4 text-right">Expected</th>
                    <th className="py-3 pr-4 text-right">
                      Actual {forecast.calendarProfile[targetMonthIndex - 1]?.monthShort}
                    </th>
                    <th className="py-3 pr-6 text-right">Budget Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {visibleBreakdown.map(({ row, entryCount }) => {
                    const isExpanded = Boolean(expandedCategories[row.category]);
                    const sharePct =
                      totalExpectedSum > 0
                        ? (row.expectedAmount / totalExpectedSum) * 100
                        : 0;
                    const overBudget =
                      row.budgetTarget !== null &&
                      row.expectedAmount > row.budgetTarget;

                    return (
                      <React.Fragment key={row.category}>
                        <tr
                          onClick={() => toggleCategory(row.category)}
                          className={`cursor-pointer transition-colors ${
                            isExpanded ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-3 pl-6 pr-4">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleCategory(row.category);
                              }}
                              className="flex items-center gap-2 text-left"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                              )}
                              <span
                                className="w-2.5 h-2.5 rounded-sm shrink-0"
                                style={{ backgroundColor: row.color }}
                              />
                              <span className="font-medium text-slate-900">
                                {row.category}
                              </span>
                              <span className="text-xs font-mono text-slate-400 tabular-nums">
                                · {entryCount}
                              </span>
                            </button>
                          </td>
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.min(100, Math.max(2, sharePct))}%`,
                                    backgroundColor: row.color,
                                  }}
                                />
                              </div>
                              <span className="text-xs font-mono text-slate-500 w-9 text-right tabular-nums">
                                {Math.round(sharePct)}%
                              </span>
                            </div>
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                            {formatCurrency(row.recurringPortion, forecast.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                            {formatCurrency(row.variablePortion, forecast.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                            {formatCurrency(row.expectedAmount, forecast.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-xs text-teal-700 font-medium tabular-nums">
                            {row.historicalSameMonth !== null
                              ? formatCurrency(row.historicalSameMonth, forecast.currency)
                              : '—'}
                          </td>
                          <td
                            className={`py-3 pr-6 text-right font-mono text-xs tabular-nums ${
                              overBudget
                                ? 'text-red-600 font-semibold'
                                : row.budgetTarget !== null
                                  ? 'text-emerald-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {row.budgetTarget !== null
                              ? `${formatWholeCurrency(row.budgetTarget, forecast.currency)}${
                                  overBudget ? ' (Over)' : ''
                                }`
                              : 'Not set'}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr>
                            <td colSpan={7} className="p-0">
                              {renderCategoryDrilldown(row.category)}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 text-sm font-semibold text-slate-900">
                    <td className="py-3 pl-6 pr-4">
                      Total · {forecast.targetMonthName}{' '}
                      <span className="text-xs font-mono font-normal text-slate-500 tabular-nums">
                        ({totalDisplayedEntries}{' '}
                        {totalDisplayedEntries === 1 ? 'entry' : 'entries'})
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-xs font-mono text-slate-500 text-right tabular-nums">
                      100%
                    </td>
                    <td className="py-3 pr-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {formatCurrency(totalRecurringSum, forecast.currency)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {formatCurrency(totalVariableSum, forecast.currency)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatCurrency(totalExpectedSum, forecast.currency)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono text-xs font-bold text-teal-700 tabular-nums">
                      {hasRecordedMonthData
                        ? formatCurrency(totalActualSum, forecast.currency)
                        : '—'}
                    </td>
                    <td className="py-3 pr-6" />
                  </tr>
                </tfoot>
              </table>
            </div>

            {notedTransfers.entries.length > 0 && (
              <div className="border-t border-slate-200 bg-slate-50/40">
                <button
                  type="button"
                  onClick={() => setShowNotedTransfers((v) => !v)}
                  className="w-full px-4 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {showNotedTransfers ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="text-xs font-semibold text-slate-700">
                      Noted Only · Transfers &amp; Debt Payments
                    </span>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      · {notedTransfers.entries.length}{' '}
                      {notedTransfers.entries.length === 1 ? 'entry' : 'entries'} · Excluded from totals
                    </span>
                  </div>
                  <span className="text-xs font-mono font-medium text-slate-600 pl-6 sm:pl-0 tabular-nums whitespace-nowrap">
                    {formatCurrency(notedTransfers.totalAmount, forecast.currency)} noted
                  </span>
                </button>

                {showNotedTransfers && (
                  <div className="px-4 sm:px-6 pb-4">
                    <div className="md:hidden divide-y divide-slate-200/80 bg-white border border-slate-200 rounded-lg">
                      {notedTransfers.entries.map((tx) => (
                        <div key={tx.id} className="p-3 space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-medium text-slate-900 break-words">
                                  {tx.merchant}
                                </span>
                                {tx.splitGroupId && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded">
                                    Split
                                  </span>
                                )}
                              </div>
                              {tx.notes && (
                                <div className="text-[11px] text-teal-700 truncate">
                                  {tx.notes}
                                </div>
                              )}
                              {tx.rawDescription && tx.rawDescription !== tx.merchant && (
                                <div className="text-[11px] font-mono text-slate-400 truncate">
                                  {tx.rawDescription}
                                </div>
                              )}
                              <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                                {tx.date} · {accountMap.get(tx.accountId) || 'Account'}
                              </div>
                            </div>
                            <div className="text-sm font-mono font-semibold text-slate-600 whitespace-nowrap tabular-nums shrink-0">
                              {tx.type === 'credit' ? '+' : ''}
                              {formatCurrency(tx.amount, forecast.currency)}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => onSplitTransaction(tx)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-slate-50 hover:bg-teal-50 hover:text-teal-800 border border-slate-200 hover:border-teal-200 rounded-md whitespace-nowrap shrink-0"
                            >
                              <Split className="w-3 h-3" />
                              <span>{tx.splitGroupId ? 'Edit split' : 'Split'}</span>
                            </button>
                            {renderCategorySelect(tx, true)}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto bg-white border border-slate-200 rounded-lg px-4 py-1">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="text-xs font-medium text-slate-500 border-b border-slate-200/80">
                            <th className="py-2 pr-4">Date</th>
                            <th className="py-2 pr-4">Merchant &amp; Description</th>
                            <th className="py-2 pr-4">Month</th>
                            <th className="py-2 pr-4">Account</th>
                            <th className="py-2 pr-4">Edit Category</th>
                            <th className="py-2 pr-3 text-right">Noted Amount</th>
                            <th className="py-2 text-right">Split</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {notedTransfers.entries.map((tx) => (
                            <tr key={tx.id} className="hover:bg-slate-50/70">
                              <td className="py-2 pr-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                                {tx.date}
                              </td>
                              <td className="py-2 pr-4 max-w-[320px]">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-medium text-slate-900 truncate">
                                    {tx.merchant}
                                  </span>
                                  {tx.splitGroupId && (
                                    <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded shrink-0">
                                      Split
                                    </span>
                                  )}
                                </div>
                                {tx.notes && (
                                  <div className="text-[11px] text-teal-700 truncate">
                                    {tx.notes}
                                  </div>
                                )}
                                {tx.rawDescription && tx.rawDescription !== tx.merchant && (
                                  <div className="text-[11px] font-mono text-slate-400 truncate">
                                    {tx.rawDescription}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 pr-4 font-mono text-slate-500 whitespace-nowrap">
                                {formatYearMonth(getTxMonth(tx))}
                              </td>
                              <td className="py-2 pr-4 text-slate-600 whitespace-nowrap">
                                {accountMap.get(tx.accountId) || 'Account'}
                              </td>
                              <td className="py-2 pr-4">{renderCategorySelect(tx, false)}</td>
                              <td className="py-2 pr-3 text-right font-mono font-medium text-slate-600 whitespace-nowrap tabular-nums">
                                {tx.type === 'credit' ? '+' : ''}
                                {formatCurrency(tx.amount, forecast.currency)}
                              </td>
                              <td className="py-2 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => onSplitTransaction(tx)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-teal-800 hover:bg-teal-50 border border-slate-200 hover:border-teal-200 bg-white rounded transition-colors"
                                >
                                  <Split className="w-3 h-3" />
                                  <span>{tx.splitGroupId ? 'Edit split' : 'Split'}</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Detected Recurring Commitments */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
            <div className="mb-4">
              <h2 className="text-lg font-semibold text-slate-900">
                Detected Recurring Bills &amp; Subscriptions
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Automatically identified merchants appearing consistently across 2 or more monthly statements.
              </p>
            </div>

            {forecast.recurringMerchants.length === 0 ? (
              <p className="text-sm text-slate-500 py-4">
                Upload statements for at least 2 distinct months to detect recurring bills and subscriptions automatically.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-2 pr-4">Merchant</th>
                      <th className="py-2 pr-4">Account</th>
                      <th className="py-2 pr-4">Category</th>
                      <th className="py-2 pr-4 text-right">Months Seen</th>
                      <th className="py-2 pr-4 text-right">Monthly Avg</th>
                      <th className="py-2 text-right">Annualized</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {forecast.recurringMerchants.map((rec, i) => (
                      <tr key={`${rec.merchant}-${rec.accountId}-${i}`} className="hover:bg-slate-50/70">
                        <td className="py-2 pr-4 font-medium text-slate-900">
                          {rec.merchant}
                        </td>
                        <td className="py-2 pr-4 text-xs text-slate-600">
                          {accountMap.get(rec.accountId) || 'Account'}
                        </td>
                        <td className="py-2 pr-4 text-xs text-slate-600">
                          {rec.category}
                        </td>
                        <td className="py-2 pr-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                          {rec.monthsDetected.length} mo
                        </td>
                        <td className="py-2 pr-4 text-right font-mono text-slate-900 tabular-nums">
                          {formatCurrency(rec.averageAmount, forecast.currency)}
                        </td>
                        <td className="py-2 text-right font-mono font-medium text-slate-900 tabular-nums">
                          {formatWholeCurrency(rec.annualizedCost, forecast.currency)}/yr
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
