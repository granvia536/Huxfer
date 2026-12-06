import React, { useMemo, useState } from 'react';
import { Download, Plus, Search, Split, Trash2 } from 'lucide-react';
import type {
  BankAccount,
  CategoryDefinition,
  CategoryKind,
  MerchantRule,
  Transaction,
} from '../types/ledger';
import {
  exportTransactionsCsv,
  formatCurrency,
  formatYearMonth,
  getTxMonth,
} from '../utils/format';

interface TransactionsLedgerViewProps {
  transactions: Transaction[];
  accounts: BankAccount[];
  categories: CategoryDefinition[];
  merchantRules: MerchantRule[];
  currency: string;
  selectedAccountId: string | 'all';
  onSelectAccountId: (id: string | 'all') => void;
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
  onUpdateCategoryBudget: (id: string, monthlyBudget: number | null) => Promise<void>;
  onAddRule: (rule: {
    pattern: string;
    category: string;
    applyToExisting?: boolean;
  }) => Promise<void>;
  onUpdateRule: (
    id: string,
    updates: { pattern?: string; category?: string; applyToExisting?: boolean }
  ) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
}

export const TransactionsLedgerView: React.FC<TransactionsLedgerViewProps> = ({
  transactions,
  accounts,
  categories,
  merchantRules,
  currency,
  selectedAccountId,
  onSelectAccountId,
  onUpdateTransactionCategory,
  onSplitTransaction,
  onAddCategory,
  onUpdateCategoryBudget,
  onAddRule,
  onUpdateRule,
  onDeleteRule,
}) => {
  const [subTab, setSubTab] = useState<'transactions' | 'categories'>('transactions');
  const [search, setSearch] = useState('');
  const [monthFilter, setMonthFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'debit' | 'credit' | 'low_conf'>('all');

  const [rulePrompt, setRulePrompt] = useState<{
    txId: string;
    merchant: string;
    category: string;
  } | null>(null);

  const [newCat, setNewCat] = useState({
    name: '',
    kind: 'discretionary' as CategoryKind,
    monthlyBudget: '',
    description: '',
  });

  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleCategory, setNewRuleCategory] = useState('');
  const [ruleSearch, setRuleSearch] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [savingRule, setSavingRule] = useState(false);

  const [editingBudgets, setEditingBudgets] = useState<Record<string, string>>({});

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts]
  );

  const categoryKindMap = useMemo(
    () => new Map(categories.map((c) => [c.name, c.kind])),
    [categories]
  );

  const availableMonths = useMemo(() => {
    return Array.from(new Set(transactions.map((t) => getTxMonth(t))))
      .sort()
      .reverse();
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      if (selectedAccountId !== 'all' && t.accountId !== selectedAccountId) {
        return false;
      }
      if (monthFilter !== 'all' && getTxMonth(t) !== monthFilter) {
        return false;
      }
      if (categoryFilter !== 'all' && t.category !== categoryFilter) {
        return false;
      }
      if (typeFilter === 'debit' && t.type !== 'debit') return false;
      if (typeFilter === 'credit' && t.type !== 'credit') return false;
      if (typeFilter === 'low_conf' && t.confidence >= 0.8) return false;
      if (q) {
        const hay = `${t.merchant} ${t.rawDescription} ${t.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    transactions,
    selectedAccountId,
    monthFilter,
    categoryFilter,
    typeFilter,
    search,
  ]);

  const { filteredOutflowTotal, notedTransfersTotal, notedTransfersCount } = useMemo(() => {
    let spending = 0;
    let transfers = 0;
    let transferCount = 0;
    for (const t of filteredTransactions) {
      const kind = categoryKindMap.get(t.category);
      if (kind === 'transfer') {
        transfers += t.amount;
        transferCount += 1;
      } else if (t.type === 'debit' && kind !== 'income') {
        spending += t.amount;
      }
    }
    return {
      filteredOutflowTotal: Math.round(spending * 100) / 100,
      notedTransfersTotal: Math.round(transfers * 100) / 100,
      notedTransfersCount: transferCount,
    };
  }, [filteredTransactions, categoryKindMap]);

  const handleCategoryChange = async (tx: Transaction, nextCategory: string) => {
    if (nextCategory === tx.category) return;
    await onUpdateTransactionCategory(tx.id, nextCategory, true, true);
    setRulePrompt({
      txId: tx.id,
      merchant: tx.merchant,
      category: nextCategory,
    });
  };

  const handleRemoveLastRule = async () => {
    if (!rulePrompt) return;
    await onUpdateTransactionCategory(
      rulePrompt.txId,
      rulePrompt.category,
      false,
      false,
      true
    );
    setRulePrompt(null);
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const pattern = newRulePattern.trim();
    const targetCat = newRuleCategory || categories[0]?.name || '';
    if (pattern.length < 2 || !targetCat) return;
    setSavingRule(true);
    setRuleError(null);
    try {
      await onAddRule({
        pattern,
        category: targetCat,
        applyToExisting: true,
      });
      setNewRulePattern('');
    } catch (err) {
      setRuleError(
        err instanceof Error ? err.message : 'Unable to save company rule.'
      );
    } finally {
      setSavingRule(false);
    }
  };

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return merchantRules;
    return merchantRules.filter(
      (r) =>
        r.pattern.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
    );
  }, [merchantRules, ruleSearch]);

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCat.name.trim()) return;
    const budgetNum = newCat.monthlyBudget.trim()
      ? Number(newCat.monthlyBudget)
      : null;
    await onAddCategory({
      name: newCat.name.trim(),
      kind: newCat.kind,
      monthlyBudget:
        budgetNum !== null && Number.isFinite(budgetNum) && budgetNum >= 0
          ? budgetNum
          : null,
      description: newCat.description.trim(),
    });
    setNewCat({ name: '', kind: 'discretionary', monthlyBudget: '', description: '' });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('transactions')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              subTab === 'transactions'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Transactions ({transactions.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('categories')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              subTab === 'categories'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Categories &amp; Company Rules ({merchantRules.length})
          </button>
        </div>

        {subTab === 'transactions' && (
          <button
            type="button"
            disabled={filteredTransactions.length === 0}
            onClick={() => exportTransactionsCsv(filteredTransactions, accounts)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <Download className="w-3.5 h-3.5" />
            Download CSV
          </button>
        )}
      </div>

      {subTab === 'transactions' ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          {/* Filter Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pb-5 border-b border-slate-200">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search merchant or raw description..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>

            <select
              value={selectedAccountId}
              onChange={(e) => onSelectAccountId(e.target.value)}
              aria-label="Filter by account"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All {accounts.length} Accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>

            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter by month"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All Months</option>
              {availableMonths.map((ym) => (
                <option key={ym} value={ym}>
                  {formatYearMonth(ym)}
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All Categories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3 border-b border-slate-100">
            <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
              {(
                [
                  { key: 'all', label: 'All' },
                  { key: 'debit', label: 'Spending' },
                  { key: 'credit', label: 'Credits' },
                  { key: 'low_conf', label: 'Needs Review' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setTypeFilter(tab.key)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                    typeFilter === tab.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="text-xs text-slate-500 font-mono tabular-nums">
              {filteredTransactions.length} rows · Spending sum:{' '}
              <span className="text-slate-900 font-medium">
                {formatCurrency(filteredOutflowTotal, currency)}
              </span>
              {notedTransfersCount > 0 && (
                <span className="text-slate-400">
                  {' '}
                  · {notedTransfersCount} transfer/debt noted (excluded):{' '}
                  {formatCurrency(notedTransfersTotal, currency)}
                </span>
              )}
            </div>
          </div>

          {rulePrompt && (
            <div className="my-3 p-3 rounded-lg border border-teal-200 bg-teal-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-slate-800">
                Saved in Company Rules database:{' '}
                <strong className="font-semibold">{rulePrompt.merchant}</strong> will always be placed in{' '}
                <strong className="font-semibold">{rulePrompt.category}</strong> (applied to matching rows &amp; future uploads).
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
                  onClick={handleRemoveLastRule}
                  className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  Only this row (don&apos;t save rule)
                </button>
              </div>
            </div>
          )}

          {filteredTransactions.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm font-medium text-slate-700">
                {transactions.length === 0
                  ? 'No categorized transactions yet'
                  : 'No transactions match your current filters'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {transactions.length === 0
                  ? 'Upload a bank statement PDF in the Overview tab to populate your ledger.'
                  : 'Try clearing the search query or switching filters.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-2.5 pr-4">Date</th>
                    <th className="py-2.5 pr-4">Account</th>
                    <th className="py-2.5 pr-4">Merchant &amp; Description</th>
                    <th className="py-2.5 pr-4">Category</th>
                    <th className="py-2.5 pr-4 text-right">Confidence</th>
                    <th className="py-2.5 pr-3 text-right">Amount</th>
                    <th className="py-2.5 text-right">Split</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredTransactions.map((tx) => {
                    const accName = accountMap.get(tx.accountId)?.name || 'Account';
                    const isLowConf = tx.confidence < 0.78;
                    return (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="py-2 pr-4 font-mono text-xs text-slate-600 whitespace-nowrap tabular-nums">
                          {tx.date}
                        </td>
                        <td className="py-2 pr-4 text-xs text-slate-600 whitespace-nowrap">
                          {accName}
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
                            <div className="text-xs text-teal-700 truncate">
                              {tx.notes}
                            </div>
                          )}
                          {tx.rawDescription &&
                            tx.rawDescription !== tx.merchant && (
                              <div className="text-xs text-slate-400 truncate font-mono">
                                {tx.rawDescription}
                              </div>
                            )}
                        </td>
                        <td className="py-2 pr-4">
                          <select
                            value={tx.category}
                            onChange={(e) =>
                              handleCategoryChange(tx, e.target.value)
                            }
                            aria-label={`Category for ${tx.merchant}`}
                            className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-md bg-white text-slate-800 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                          >
                            {categories.map((c) => (
                              <option key={c.id} value={c.name}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 pr-4 text-right whitespace-nowrap">
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              tx.classificationSource === 'user_override' ||
                              tx.classificationSource === 'learned_rule'
                                ? 'text-teal-700'
                                : isLowConf
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {tx.classificationSource === 'user_override'
                              ? 'Manual'
                              : tx.classificationSource === 'learned_rule'
                                ? 'Learned'
                                : `${Math.round(tx.confidence * 100)}% ML`}
                          </span>
                        </td>
                        <td
                          className={`py-2 pr-3 text-right font-mono font-medium whitespace-nowrap tabular-nums ${
                            categoryKindMap.get(tx.category) === 'transfer'
                              ? 'text-slate-500'
                              : tx.type === 'credit'
                                ? 'text-emerald-700'
                                : 'text-slate-900'
                          }`}
                        >
                          {tx.type === 'credit' ? '+' : '-'}
                          {formatCurrency(tx.amount, currency)}
                          {categoryKindMap.get(tx.category) === 'transfer' && (
                            <span className="block text-[10px] font-sans font-normal text-slate-400">
                              Noted (excluded)
                            </span>
                          )}
                        </td>
                        <td className="py-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onSplitTransaction(tx)}
                            title={tx.splitGroupId ? 'Edit split parts' : 'Split by price and category'}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-teal-800 hover:bg-teal-50 border border-slate-200 hover:border-teal-200 rounded transition-colors"
                          >
                            <Split className="w-3 h-3" />
                            <span>{tx.splitGroupId ? 'Edit split' : 'Split'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Categories & Monthly Budgets */}
          <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
            <div className="mb-5">
              <h2 className="text-lg font-semibold text-slate-900">
                Defined Spending Categories &amp; Monthly Targets
              </h2>
              <p className="text-sm text-slate-600 mt-0.5">
                Every PDF upload classifies transactions strictly into these categories. Set optional monthly budgets to highlight overruns.
              </p>
            </div>

            <form
              onSubmit={handleCreateCategory}
              className="mb-6 p-4 rounded-lg border border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
            >
              <div className="sm:col-span-1">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  New Category Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Childcare"
                  value={newCat.name}
                  onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Type
                </label>
                <select
                  value={newCat.kind}
                  onChange={(e) =>
                    setNewCat({ ...newCat, kind: e.target.value as CategoryKind })
                  }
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
                  Monthly Budget
                </label>
                <input
                  type="number"
                  min="0"
                  step="10"
                  placeholder="Optional"
                  value={newCat.monthlyBudget}
                  onChange={(e) =>
                    setNewCat({ ...newCat, monthlyBudget: e.target.value })
                  }
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-md bg-white"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Add Category
              </button>
            </form>

            <div className="divide-y divide-slate-100">
              {categories.map((cat) => {
                const draft =
                  editingBudgets[cat.id] !== undefined
                    ? editingBudgets[cat.id]
                    : cat.monthlyBudget !== null
                      ? String(cat.monthlyBudget)
                      : '';
                return (
                  <div
                    key={cat.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="text-sm font-semibold text-slate-900">
                          {cat.name}
                        </span>
                        <span className="text-xs text-slate-400">
                          · {cat.kind}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        {cat.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-slate-500">Target</span>
                      <input
                        type="number"
                        min="0"
                        step="10"
                        placeholder="No cap"
                        value={draft}
                        onChange={(e) =>
                          setEditingBudgets((prev) => ({
                            ...prev,
                            [cat.id]: e.target.value,
                          }))
                        }
                        onBlur={() => {
                          const raw = draft.trim();
                          const parsed = raw ? Number(raw) : null;
                          if (
                            parsed === null ||
                            (Number.isFinite(parsed) && parsed >= 0)
                          ) {
                            if (parsed !== cat.monthlyBudget) {
                              onUpdateCategoryBudget(cat.id, parsed);
                            }
                          }
                        }}
                        aria-label={`Monthly budget for ${cat.name}`}
                        className="w-28 px-2.5 py-1 text-right text-xs font-mono border border-slate-200 rounded bg-white tabular-nums"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Company Name Rules Database */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Company Name Rules Database
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                Every company rule saved here is remembered permanently across all accounts and applied automatically to existing entries and future PDF uploads.
              </p>
            </div>

            <form
              onSubmit={handleCreateRule}
              className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2.5"
            >
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Company / Shop Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Camper, Zapateria, Vivers"
                  value={newRulePattern}
                  onChange={(e) => setNewRulePattern(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Always Put In Category
                </label>
                <select
                  value={newRuleCategory || categories[0]?.name || ''}
                  onChange={(e) => setNewRuleCategory(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              {ruleError && (
                <p className="text-xs text-red-600">{ruleError}</p>
              )}
              <button
                type="submit"
                disabled={savingRule || newRulePattern.trim().length < 2}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Save Company Rule
              </button>
            </form>

            {merchantRules.length > 3 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  placeholder="Search saved companies..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                />
              </div>
            )}

            {merchantRules.length === 0 ? (
              <div className="py-8 text-center border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
                <p className="text-xs text-slate-600">
                  No company rules saved yet. Add one above or change any transaction&apos;s category to save it automatically.
                </p>
              </div>
            ) : filteredRules.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No saved company rules match &ldquo;{ruleSearch}&rdquo;.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
                {filteredRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-xs font-mono font-semibold text-slate-900 truncate">
                        {rule.pattern}
                      </div>
                      <select
                        value={rule.category}
                        onChange={(e) =>
                          onUpdateRule(rule.id, {
                            category: e.target.value,
                            applyToExisting: true,
                          })
                        }
                        aria-label={`Category rule for ${rule.pattern}`}
                        className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-700"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.name}>
                            → {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteRule(rule.id)}
                      aria-label={`Delete rule for ${rule.pattern}`}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
