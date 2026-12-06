import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  Sparkles,
  Split,
} from 'lucide-react';
import type {
  BankAccount,
  CategoryDefinition,
  CategoryKind,
  Transaction,
} from '../types/ledger';
import {
  formatCurrency,
  formatWholeCurrency,
  formatYearMonth,
  getTxMonth,
} from '../utils/format';

interface MonthlyExpensesViewProps {
  transactions: Transaction[];
  accounts: BankAccount[];
  categories: CategoryDefinition[];
  currency: string;
  selectedAccountId: string | 'all';
  includeTransfers: boolean;
  isRecategorizing: boolean;
  recategorizeError: string | null;
  onSelectAccountId: (id: string | 'all') => void;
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
  onRecategorize: () => Promise<void>;
  onGoToUpload: () => void;
  requestedMonth?: string | null;
}

export const MonthlyExpensesView: React.FC<MonthlyExpensesViewProps> = ({
  transactions,
  accounts,
  categories,
  currency,
  selectedAccountId,
  includeTransfers,
  isRecategorizing,
  recategorizeError,
  onSelectAccountId,
  onToggleTransfers,
  onUpdateTransactionCategory,
  onSplitTransaction,
  onAddCategory,
  onRecategorize,
  onGoToUpload,
  requestedMonth,
}) => {
  const [viewMode, setViewMode] = useState<'itemized' | 'matrix'>('itemized');
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({});
  const [showNotedTransfers, setShowNotedTransfers] = useState(false);
  const [showZeroCategories, setShowZeroCategories] = useState(false);
  const [showAddCat, setShowAddCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatKind, setNewCatKind] = useState<CategoryKind>('discretionary');
  const [newCatDesc, setNewCatDesc] = useState('');

  const [selectedCell, setSelectedCell] = useState<{
    category: string;
    month: string;
  } | null>(null);

  const [rulePrompt, setRulePrompt] = useState<{
    txId: string;
    merchant: string;
    category: string;
  } | null>(null);

  const NEW_CAT_SENTINEL = '__add_new_category__';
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

  const scopedTransactions = useMemo(() => {
    return transactions.filter((t) =>
      selectedAccountId === 'all' ? true : t.accountId === selectedAccountId
    );
  }, [transactions, selectedAccountId]);

  const availableMonthsDesc = useMemo(() => {
    return Array.from(new Set(scopedTransactions.map((t) => getTxMonth(t))))
      .filter((m) => /^\d{4}-\d{2}$/.test(m))
      .sort()
      .reverse();
  }, [scopedTransactions]);

  const availableMonthsAsc = useMemo(
    () => [...availableMonthsDesc].reverse(),
    [availableMonthsDesc]
  );

  const [selectedMonth, setSelectedMonth] = useState<string>(
    requestedMonth && availableMonthsDesc.includes(requestedMonth)
      ? requestedMonth
      : availableMonthsDesc[0] || ''
  );

  useEffect(() => {
    if (requestedMonth && availableMonthsDesc.includes(requestedMonth)) {
      setSelectedMonth(requestedMonth);
    }
  }, [requestedMonth, availableMonthsDesc]);

  useEffect(() => {
    if (availableMonthsDesc.length === 0) {
      setSelectedMonth('');
      return;
    }
    if (!selectedMonth || !availableMonthsDesc.includes(selectedMonth)) {
      setSelectedMonth(availableMonthsDesc[0]);
    }
  }, [availableMonthsDesc, selectedMonth]);

  const spendingCategories = useMemo(() => {
    return categories.filter((c) => {
      if (c.kind === 'income' || c.kind === 'transfer') return false;
      return true;
    });
  }, [categories]);

  // Single Month Itemized Data
  const monthSummary = useMemo(() => {
    const monthTx = scopedTransactions.filter(
      (t) => getTxMonth(t) === selectedMonth
    );

    const incomeTotal = monthTx
      .filter((t) => {
        const cat = categoryMap.get(t.category);
        if (cat?.kind === 'transfer') return false;
        return t.type === 'credit' || cat?.kind === 'income';
      })
      .reduce((s, t) => s + t.amount, 0);

    const spendingTx = monthTx.filter((t) => {
      if (t.type !== 'debit') return false;
      const cat = categoryMap.get(t.category);
      if (cat?.kind === 'income' || cat?.kind === 'transfer') return false;
      return true;
    });

    const transferItems = monthTx
      .filter((t) => categoryMap.get(t.category)?.kind === 'transfer')
      .sort((a, b) => b.date.localeCompare(a.date));

    const transferTotal = transferItems.reduce((s, t) => s + t.amount, 0);

    const totalExpenses = spendingTx.reduce((s, t) => s + t.amount, 0);

    const byCat = new Map<string, Transaction[]>();
    for (const tx of spendingTx) {
      const list = byCat.get(tx.category) ?? [];
      list.push(tx);
      byCat.set(tx.category, list);
    }

    const rows = spendingCategories
      .map((cat) => {
        const items = (byCat.get(cat.name) ?? []).sort((a, b) =>
          b.date.localeCompare(a.date)
        );
        const total = items.reduce((s, t) => s + t.amount, 0);
        return {
          category: cat,
          items,
          total: Math.round(total * 100) / 100,
        };
      })
      .filter((r) => showZeroCategories || r.items.length > 0)
      .sort((a, b) => b.total - a.total);

    return {
      incomeTotal: Math.round(incomeTotal * 100) / 100,
      totalExpenses: Math.round(totalExpenses * 100) / 100,
      netCashFlow: Math.round((incomeTotal - totalExpenses) * 100) / 100,
      itemCount: spendingTx.length,
      transferItems,
      transferTotal: Math.round(transferTotal * 100) / 100,
      rows,
    };
  }, [
    scopedTransactions,
    selectedMonth,
    categoryMap,
    spendingCategories,
    showZeroCategories,
  ]);

  // Auto-expand top 3 categories on first month load
  useEffect(() => {
    if (monthSummary.rows.length > 0 && Object.keys(expandedCategories).length === 0) {
      const initial: Record<string, boolean> = {};
      for (const row of monthSummary.rows.slice(0, 3)) {
        initial[row.category.name] = true;
      }
      setExpandedCategories(initial);
    }
  }, [monthSummary.rows, expandedCategories]);

  // Matrix Data (Category x Month)
  const matrixData = useMemo(() => {
    const spendingTx = scopedTransactions.filter((t) => {
      if (t.type !== 'debit') return false;
      const cat = categoryMap.get(t.category);
      if (cat?.kind === 'income' || cat?.kind === 'transfer') return false;
      return true;
    });

    const cellMap = new Map<string, number>();
    const colTotals = new Map<string, number>();
    const notedTransferTotals = new Map<string, number>();

    for (const tx of scopedTransactions) {
      if (categoryMap.get(tx.category)?.kind === 'transfer') {
        const txMonth = getTxMonth(tx);
        notedTransferTotals.set(
          txMonth,
          (notedTransferTotals.get(txMonth) ?? 0) + tx.amount
        );
      }
    }

    for (const tx of spendingTx) {
      const txMonth = getTxMonth(tx);
      const key = `${tx.category}::${txMonth}`;
      cellMap.set(key, (cellMap.get(key) ?? 0) + tx.amount);
      colTotals.set(
        txMonth,
        (colTotals.get(txMonth) ?? 0) + tx.amount
      );
    }

    const rows = spendingCategories
      .map((cat) => {
        const values = availableMonthsAsc.map((m) =>
          Math.round((cellMap.get(`${cat.name}::${m}`) ?? 0) * 100) / 100
        );
        const total = Math.round(values.reduce((s, v) => s + v, 0) * 100) / 100;
        const avg =
          availableMonthsAsc.length > 0
            ? Math.round((total / availableMonthsAsc.length) * 100) / 100
            : 0;
        return {
          category: cat,
          values,
          total,
          avg,
        };
      })
      .filter((r) => showZeroCategories || r.total > 0)
      .sort((a, b) => b.total - a.total);

    const monthCount = Math.max(1, availableMonthsAsc.length);
    const grandTotal =
      Math.round(
        availableMonthsAsc.reduce((s, m) => s + (colTotals.get(m) ?? 0), 0) * 100
      ) / 100;
    const grandAvg = Math.round((grandTotal / monthCount) * 100) / 100;
    const notedTransfersGrandTotal =
      Math.round(
        availableMonthsAsc.reduce(
          (s, m) => s + (notedTransferTotals.get(m) ?? 0),
          0
        ) * 100
      ) / 100;

    return {
      rows,
      colTotals,
      grandTotal,
      grandAvg,
      notedTransferTotals,
      notedTransfersGrandTotal,
    };
  }, [
    scopedTransactions,
    categoryMap,
    spendingCategories,
    availableMonthsAsc,
    showZeroCategories,
  ]);

  const drilldownTransactions = useMemo(() => {
    if (!selectedCell) return [];
    const isTransferCell =
      categoryMap.get(selectedCell.category)?.kind === 'transfer';
    return scopedTransactions
      .filter((t) => {
        if (getTxMonth(t) !== selectedCell.month) return false;
        if (isTransferCell) {
          return categoryMap.get(t.category)?.kind === 'transfer';
        }
        return t.type === 'debit' && t.category === selectedCell.category;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [scopedTransactions, selectedCell, categoryMap]);

  const handleCategoryChange = async (tx: Transaction, nextCat: string) => {
    if (nextCat === NEW_CAT_SENTINEL) {
      setInlineNewCatTxId(tx.id);
      setInlineCatName('');
      setInlineCatError(null);
      return;
    }
    if (tx.category === nextCat) return;
    await onUpdateTransactionCategory(tx.id, nextCat, true, true);
    setRulePrompt({ txId: tx.id, merchant: tx.merchant, category: nextCat });
  };

  const handleInlineCreateAndAssign = async (tx: Transaction) => {
    const clean = inlineCatName.trim();
    if (!clean) return;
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
        err instanceof Error ? err.message : 'Unable to create category.'
      );
    }
  };

  const renderCategorySelect = (tx: Transaction, compact = false) => {
    const isCreating = inlineNewCatTxId === tx.id;
    return (
      <div className="space-y-1.5">
        <select
          value={isCreating ? NEW_CAT_SENTINEL : tx.category}
          onChange={(e) => handleCategoryChange(tx, e.target.value)}
          aria-label={`Change category for ${tx.merchant}`}
          className={`${
            compact ? 'w-full max-w-[220px] px-2.5 py-1.5' : 'px-2 py-1'
          } text-xs border border-slate-200 rounded bg-white text-slate-800`}
        >
          {categories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
          <option value={NEW_CAT_SENTINEL}>+ Add new category...</option>
        </select>

        {isCreating && (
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
              disabled={!inlineCatName.trim()}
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

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    await onAddCategory({
      name: newCatName.trim(),
      kind: newCatKind,
      monthlyBudget: null,
      description: newCatDesc.trim(),
    });
    setNewCatName('');
    setNewCatDesc('');
    setShowAddCat(false);
  };

  const allExpanded =
    monthSummary.rows.length > 0 &&
    monthSummary.rows.every((r) => expandedCategories[r.category.name]);

  const toggleAllExpanded = () => {
    const next: Record<string, boolean> = {};
    for (const r of monthSummary.rows) {
      next[r.category.name] = !allExpanded;
    }
    setExpandedCategories(next);
  };

  if (transactions.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-12 text-center">
        <h2 className="text-lg font-semibold text-slate-900">
          No monthly expenses uploaded yet
        </h2>
        <p className="text-sm text-slate-600 max-w-lg mx-auto mt-1.5">
          Upload your monthly bank or credit card PDF statements to see every expense itemized by category like Groceries, Transport, Restaurants &amp; Cafes, Telephone &amp; Internet, IBI, Taxes, and Travel.
        </p>
        <button
          type="button"
          onClick={onGoToUpload}
          className="mt-5 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
        >
          Upload First Statement
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('itemized')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'itemized'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Monthly Itemized
              </button>
              <button
                type="button"
                onClick={() => setViewMode('matrix')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'matrix'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Category × Month Matrix
              </button>
            </div>

            <select
              value={selectedAccountId}
              onChange={(e) => onSelectAccountId(e.target.value)}
              aria-label="Filter monthly expenses by account"
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All {accounts.length} Accounts Combined</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowAddCat((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New Category
            </button>

            <button
              type="button"
              disabled={isRecategorizing}
              onClick={onRecategorize}
              title="Re-run machine learning classification on existing transactions using your latest categories"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              {isRecategorizing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Re-classifying...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  Re-classify with ML
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
          {viewMode === 'itemized' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {availableMonthsDesc.map((ym) => {
                const active = ym === selectedMonth;
                return (
                  <button
                    key={ym}
                    type="button"
                    onClick={() => setSelectedMonth(ym)}
                    className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md border transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {formatYearMonth(ym)}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="text-xs text-slate-500">
              Click any cell in the matrix below to view its itemized transactions
            </span>
          )}

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showZeroCategories}
                onChange={(e) => setShowZeroCategories(e.target.checked)}
                className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
              Show empty categories
            </label>
            <span className="text-slate-500">
              Transfers &amp; debts noted separately (excluded from totals)
            </span>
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
                What belongs here (for ML)
              </label>
              <input
                type="text"
                placeholder="e.g., Veterinary, pet food"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-4 py-1.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => setShowAddCat(false)}
                className="px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {recategorizeError && (
          <div
            role="alert"
            className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-900 text-xs"
          >
            {recategorizeError}
          </div>
        )}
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

      {viewMode === 'itemized' ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Month Summary Strip */}
          <div className="p-4 sm:p-6 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="grid grid-cols-3 gap-3 sm:gap-8">
              <div>
                <div className="text-xs text-slate-500 truncate">
                  {formatYearMonth(selectedMonth)} Out
                </div>
                <div className="mt-1 text-base sm:text-2xl font-mono font-bold text-slate-900 tabular-nums">
                  {formatCurrency(monthSummary.totalExpenses, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500 truncate">Income</div>
                <div className="mt-1 text-base sm:text-2xl font-mono font-bold text-emerald-700 tabular-nums">
                  {formatCurrency(monthSummary.incomeTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500 truncate">Net Flow</div>
                <div
                  className={`mt-1 text-base sm:text-2xl font-mono font-bold tabular-nums ${
                    monthSummary.netCashFlow >= 0
                      ? 'text-emerald-700'
                      : 'text-red-600'
                  }`}
                >
                  {monthSummary.netCashFlow >= 0 ? '+' : ''}
                  {formatCurrency(monthSummary.netCashFlow, currency)}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={toggleAllExpanded}
              className="self-start sm:self-center px-3.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              {allExpanded ? 'Collapse All Categories' : 'Expand All Itemized'}
            </button>
          </div>

          {monthSummary.rows.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No expenses recorded for {formatYearMonth(selectedMonth)} in this account scope.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {monthSummary.rows.map(({ category, items, total }) => {
                const isExpanded = Boolean(expandedCategories[category.name]);
                const sharePct =
                  monthSummary.totalExpenses > 0
                    ? (total / monthSummary.totalExpenses) * 100
                    : 0;
                const overBudget =
                  category.monthlyBudget !== null &&
                  total > category.monthlyBudget;

                return (
                  <div key={category.id}>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCategories((prev) => ({
                          ...prev,
                          [category.name]: !prev[category.name],
                        }))
                      }
                      className="w-full px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span
                          className="w-3 h-3 rounded-sm shrink-0"
                          style={{ backgroundColor: category.color }}
                        />
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-slate-900">
                            {category.name}
                          </span>
                          <span className="ml-2 text-xs text-slate-500 font-mono tabular-nums">
                            · {items.length} {items.length === 1 ? 'item' : 'items'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-5 sm:gap-6 pl-7 sm:pl-0 shrink-0">
                        <div className="hidden md:flex items-center gap-2 w-40">
                          <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, Math.max(total > 0 ? 3 : 0, sharePct))}%`,
                                backgroundColor: category.color,
                              }}
                            />
                          </div>
                          <span className="text-xs font-mono text-slate-500 w-9 text-right tabular-nums">
                            {Math.round(sharePct)}%
                          </span>
                        </div>

                        {category.monthlyBudget !== null && (
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              overBudget ? 'text-red-600 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            / {formatWholeCurrency(category.monthlyBudget, currency)}
                          </span>
                        )}

                        <span className="text-sm font-mono font-bold text-slate-900 min-w-[90px] text-right tabular-nums">
                          {formatCurrency(total, currency)}
                        </span>
                      </div>
                    </button>

                    {isExpanded && items.length > 0 && (
                      <div className="bg-slate-50/70 border-t border-slate-100 px-4 sm:px-6 py-3">
                        {/* Mobile stacked entries */}
                        <div className="md:hidden divide-y divide-slate-200/80 bg-white border border-slate-200 rounded-lg">
                          {items.map((tx) => (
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
                                  {tx.rawDescription &&
                                    tx.rawDescription !== tx.merchant && (
                                      <div className="text-[11px] font-mono text-slate-400 truncate">
                                        {tx.rawDescription}
                                      </div>
                                    )}
                                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                                    {tx.date} · {accountMap.get(tx.accountId) || 'Account'}
                                  </div>
                                </div>
                                <div className="text-sm font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums shrink-0">
                                  {formatCurrency(tx.amount, currency)}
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

                        {/* Desktop itemized table */}
                        <div className="hidden md:block overflow-x-auto">
                          <table className="w-full text-left border-collapse">
                            <thead>
                              <tr className="text-xs font-medium text-slate-500 border-b border-slate-200/80">
                                <th className="py-2 pr-4">Date</th>
                                <th className="py-2 pr-4">Merchant &amp; Description</th>
                                <th className="py-2 pr-4">Account</th>
                                <th className="py-2 pr-4">Category</th>
                                <th className="py-2 pr-3 text-right">Amount</th>
                                <th className="py-2 text-right">Split</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/60 text-xs">
                              {items.map((tx) => (
                                <tr key={tx.id} className="hover:bg-white/80">
                                  <td className="py-2 pr-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                                    {tx.date}
                                  </td>
                                  <td className="py-2 pr-4 max-w-[300px]">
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
                                    {tx.rawDescription &&
                                      tx.rawDescription !== tx.merchant && (
                                        <div className="text-[11px] font-mono text-slate-400 truncate">
                                          {tx.rawDescription}
                                        </div>
                                      )}
                                  </td>
                                  <td className="py-2 pr-4 text-slate-600 whitespace-nowrap">
                                    {accountMap.get(tx.accountId) || 'Account'}
                                  </td>
                                  <td className="py-2 pr-4">
                                    {renderCategorySelect(tx, false)}
                                  </td>
                                  <td className="py-2 pr-3 text-right font-mono font-medium text-slate-900 whitespace-nowrap tabular-nums">
                                    {formatCurrency(tx.amount, currency)}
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
                );
              })}

              {/* Monthly Itemized Total Footer */}
              <div className="px-6 py-4 bg-slate-50 flex items-center justify-between gap-3">
                <div className="text-sm font-semibold text-slate-900">
                  Total · {formatYearMonth(selectedMonth)}{' '}
                  <span className="text-xs font-mono font-normal text-slate-500 tabular-nums">
                    ({monthSummary.itemCount}{' '}
                    {monthSummary.itemCount === 1 ? 'item' : 'items'})
                  </span>
                </div>
                <span className="text-base font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                  {formatCurrency(monthSummary.totalExpenses, currency)}
                </span>
              </div>
            </div>
          )}

          {monthSummary.transferItems.length > 0 && (
            <div className="border-t border-slate-200 bg-slate-50/40">
              <button
                type="button"
                onClick={() => setShowNotedTransfers((v) => !v)}
                className="w-full px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {showNotedTransfers ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  <span className="text-xs font-semibold text-slate-700">
                    Noted Only · Transfers &amp; Debt Payments
                  </span>
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    · {monthSummary.transferItems.length}{' '}
                    {monthSummary.transferItems.length === 1 ? 'item' : 'items'} · Excluded from totals
                  </span>
                </div>
                <span className="text-xs font-mono font-medium text-slate-600 pl-6 sm:pl-0 tabular-nums whitespace-nowrap">
                  {formatCurrency(monthSummary.transferTotal, currency)} noted
                </span>
              </button>

              {showNotedTransfers && (
                <div className="px-4 sm:px-6 pb-4">
                  <div className="md:hidden divide-y divide-slate-200/80 bg-white border border-slate-200 rounded-lg">
                    {monthSummary.transferItems.map((tx) => (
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
                            {formatCurrency(tx.amount, currency)}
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
                          <th className="py-2 pr-4">Account</th>
                          <th className="py-2 pr-4">Category</th>
                          <th className="py-2 pr-3 text-right">Noted Amount</th>
                          <th className="py-2 text-right">Split</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {monthSummary.transferItems.map((tx) => (
                          <tr key={tx.id} className="hover:bg-slate-50/70">
                            <td className="py-2 pr-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                              {tx.date}
                            </td>
                            <td className="py-2 pr-4 max-w-[300px]">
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
                            <td className="py-2 pr-4 text-slate-600 whitespace-nowrap">
                              {accountMap.get(tx.accountId) || 'Account'}
                            </td>
                            <td className="py-2 pr-4">
                              {renderCategorySelect(tx, false)}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono font-medium text-slate-600 whitespace-nowrap tabular-nums">
                              {tx.type === 'credit' ? '+' : ''}
                              {formatCurrency(tx.amount, currency)}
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
      ) : (
        /* Buxfer-style Category x Month Matrix */
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-6 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4 sticky left-0 bg-white">Category</th>
                  {availableMonthsAsc.map((ym) => (
                    <th
                      key={ym}
                      className="py-2.5 px-3 text-right font-mono whitespace-nowrap"
                    >
                      {formatYearMonth(ym)}
                    </th>
                  ))}
                  <th className="py-2.5 px-3 text-right font-semibold text-slate-800 whitespace-nowrap">
                    Total
                  </th>
                  <th className="py-2.5 pl-3 text-right font-semibold text-slate-800 whitespace-nowrap">
                    Monthly Avg
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {matrixData.rows.map((row) => (
                  <tr key={row.category.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-4 sticky left-0 bg-white font-medium text-slate-900 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: row.category.color }}
                        />
                        <span>{row.category.name}</span>
                      </div>
                    </td>
                    {availableMonthsAsc.map((ym, idx) => {
                      const val = row.values[idx] ?? 0;
                      const isSelected =
                        selectedCell?.category === row.category.name &&
                        selectedCell?.month === ym;
                      return (
                        <td key={ym} className="py-1.5 px-1 text-right">
                          <button
                            type="button"
                            disabled={val === 0}
                            onClick={() =>
                              setSelectedCell({
                                category: row.category.name,
                                month: ym,
                              })
                            }
                            className={`w-full px-2 py-1 rounded text-right font-mono text-xs tabular-nums transition-colors ${
                              isSelected
                                ? 'bg-teal-700 text-white font-semibold'
                                : val > 0
                                  ? 'text-slate-900 hover:bg-teal-50 hover:text-teal-800 cursor-pointer'
                                  : 'text-slate-300 cursor-default'
                            }`}
                          >
                            {val > 0 ? formatCurrency(val, currency) : '—'}
                          </button>
                        </td>
                      );
                    })}
                    <td className="py-2.5 px-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatCurrency(row.total, currency)}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatCurrency(row.avg, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 bg-slate-50/60 font-semibold text-sm">
                  <td className="py-3 pr-4 sticky left-0 bg-slate-50/60 text-slate-900">
                    Total Expenses
                  </td>
                  {availableMonthsAsc.map((ym) => (
                    <td
                      key={ym}
                      className="py-3 px-3 text-right font-mono text-xs font-bold text-slate-900 tabular-nums whitespace-nowrap"
                    >
                      {formatCurrency(matrixData.colTotals.get(ym) ?? 0, currency)}
                    </td>
                  ))}
                  <td className="py-3 px-3 text-right font-mono text-xs font-bold text-slate-900 tabular-nums whitespace-nowrap">
                    {formatCurrency(matrixData.grandTotal, currency)}
                  </td>
                  <td className="py-3 pl-3 text-right font-mono text-xs font-bold text-teal-800 tabular-nums whitespace-nowrap">
                    {formatCurrency(matrixData.grandAvg, currency)}
                  </td>
                </tr>
                {matrixData.notedTransfersGrandTotal > 0 && (
                  <tr className="border-t border-slate-200 bg-white text-xs text-slate-500">
                    <td className="py-2.5 pr-4 sticky left-0 bg-white">
                      Transfers &amp; Debts (Noted · Excluded)
                    </td>
                    {availableMonthsAsc.map((ym) => {
                      const val = matrixData.notedTransferTotals.get(ym) ?? 0;
                      const transferCatName =
                        categories.find((c) => c.kind === 'transfer')?.name ||
                        'Transfers';
                      return (
                        <td key={ym} className="py-1.5 px-1 text-right">
                          <button
                            type="button"
                            disabled={val === 0}
                            onClick={() =>
                              setSelectedCell({
                                category: transferCatName,
                                month: ym,
                              })
                            }
                            className={`w-full px-2 py-1 rounded text-right font-mono text-xs tabular-nums ${
                              val > 0
                                ? 'text-slate-600 hover:bg-slate-100 cursor-pointer'
                                : 'text-slate-300 cursor-default'
                            }`}
                          >
                            {val > 0 ? formatCurrency(val, currency) : '—'}
                          </button>
                        </td>
                      );
                    })}
                    <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatCurrency(matrixData.notedTransfersGrandTotal, currency)}
                    </td>
                    <td className="py-2.5 pl-3 text-right text-[11px] text-slate-400 whitespace-nowrap">
                      Not in totals
                    </td>
                  </tr>
                )}
              </tfoot>
            </table>
          </section>

          {selectedCell && (
            <section className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    {selectedCell.category} · {formatYearMonth(selectedCell.month)}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {drilldownTransactions.length} itemized{' '}
                    {drilldownTransactions.length === 1 ? 'expense' : 'expenses'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedCell(null)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  Close details
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-2 pr-4">Date</th>
                      <th className="py-2 pr-4">Merchant &amp; Description</th>
                      <th className="py-2 pr-4">Account</th>
                      <th className="py-2 pr-4">Category</th>
                      <th className="py-2 pr-3 text-right">Amount</th>
                      <th className="py-2 text-right">Split</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {drilldownTransactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="py-2 pr-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                          {tx.date}
                        </td>
                        <td className="py-2 pr-4 max-w-[300px]">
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
                        <td className="py-2 pr-4 text-slate-600 whitespace-nowrap">
                          {accountMap.get(tx.accountId) || 'Account'}
                        </td>
                        <td className="py-2 pr-4">
                          {renderCategorySelect(tx, false)}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono font-medium text-slate-900 whitespace-nowrap tabular-nums">
                          {formatCurrency(tx.amount, currency)}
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
            </section>
          )}
        </div>
      )}
    </div>
  );
};
