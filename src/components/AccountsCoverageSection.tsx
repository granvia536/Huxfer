import React, { useMemo, useState } from 'react';
import { Pencil, Plus, Trash2, Check, X } from 'lucide-react';
import type {
  AccountType,
  BankAccount,
  BankStatement,
  CategoryDefinition,
  MonthlyCalendarPoint,
  Transaction,
} from '../types/ledger';
import {
  accountTypeLabel,
  formatCurrency,
  formatWholeCurrency,
  formatYearMonth,
} from '../utils/format';

interface AccountsCoverageSectionProps {
  accounts: BankAccount[];
  statements: BankStatement[];
  transactions: Transaction[];
  categories: CategoryDefinition[];
  calendarProfile: MonthlyCalendarPoint[];
  currency: string;
  onUpdateAccount: (
    id: string,
    updates: Partial<Pick<BankAccount, 'name' | 'institution' | 'accountType' | 'lastFour'>>
  ) => Promise<void>;
  onAddAccount: (account: {
    name: string;
    institution: string;
    accountType: AccountType;
    lastFour: string;
  }) => Promise<void>;
  onDeleteStatement: (id: string) => Promise<void>;
  onReassignStatementAccount: (statementId: string, accountId: string) => Promise<void>;
  onSelectMonthForForecast: (monthIndex: number) => void;
  onSelectMonthForExpenses: (yearMonth: string) => void;
}

export const AccountsCoverageSection: React.FC<AccountsCoverageSectionProps> = ({
  accounts,
  statements,
  transactions,
  categories,
  calendarProfile,
  currency,
  onUpdateAccount,
  onAddAccount,
  onDeleteStatement,
  onReassignStatementAccount,
  onSelectMonthForForecast,
  onSelectMonthForExpenses,
}) => {
  const [editingAccId, setEditingAccId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    institution: '',
    accountType: 'checking' as AccountType,
    lastFour: '',
  });
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [newAcc, setNewAcc] = useState({
    name: '',
    institution: '',
    accountType: 'checking' as AccountType,
    lastFour: '',
  });

  const { notedTransfersByAcc, notedTransfersByStmt } = useMemo(() => {
    const transferCats = new Set(
      categories.filter((c) => c.kind === 'transfer').map((c) => c.name)
    );
    const byAcc = new Map<string, number>();
    const byStmt = new Map<string, number>();
    for (const tx of transactions) {
      if (!transferCats.has(tx.category)) continue;
      byAcc.set(tx.accountId, (byAcc.get(tx.accountId) ?? 0) + tx.amount);
      byStmt.set(tx.statementId, (byStmt.get(tx.statementId) ?? 0) + tx.amount);
    }
    return { notedTransfersByAcc: byAcc, notedTransfersByStmt: byStmt };
  }, [transactions, categories]);

  const startEdit = (acc: BankAccount) => {
    setEditingAccId(acc.id);
    setEditForm({
      name: acc.name,
      institution: acc.institution,
      accountType: acc.accountType,
      lastFour: acc.lastFour,
    });
  };

  const saveEdit = async (id: string) => {
    if (!editForm.name.trim()) return;
    await onUpdateAccount(id, editForm);
    setEditingAccId(null);
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAcc.name.trim()) return;
    await onAddAccount(newAcc);
    setNewAcc({ name: '', institution: '', accountType: 'checking', lastFour: '' });
    setShowAddAccount(false);
  };

  const accMap = new Map(accounts.map((a) => [a.id, a]));

  return (
    <div className="space-y-8">
      {/* 12-Month Multi-Account Coverage Matrix */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Annual Coverage Across Your {accounts.length} Accounts
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Track statement completeness month by month. Click any month to inspect its detailed forecast.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {statements.length} PDF {statements.length === 1 ? 'statement' : 'statements'} stored
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {calendarProfile.map((m) => {
            const fullCoverage = m.accountsCoveredCount >= accounts.length;
            const partialCoverage =
              m.accountsCoveredCount > 0 && m.accountsCoveredCount < accounts.length;

            return (
              <button
                key={m.monthIndex}
                type="button"
                onClick={() => {
                  if (m.hasStatement && m.actualYearMonth) {
                    onSelectMonthForExpenses(m.actualYearMonth);
                  } else {
                    onSelectMonthForForecast(m.monthIndex);
                  }
                }}
                className="text-left p-3.5 rounded-lg border border-slate-200 hover:border-teal-600 bg-white hover:bg-slate-50/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    {m.monthShort}
                  </span>
                  <span
                    className={`text-xs font-mono ${
                      fullCoverage
                        ? 'text-emerald-700'
                        : partialCoverage
                          ? 'text-amber-700'
                          : 'text-slate-400'
                    }`}
                  >
                    {m.accountsCoveredCount}/{accounts.length}
                  </span>
                </div>

                <div className="mt-2 font-mono text-sm font-medium text-slate-900 tabular-nums">
                  {m.actualSpend !== null
                    ? formatWholeCurrency(m.actualSpend, currency)
                    : m.projectedSpend > 0
                      ? `~${formatWholeCurrency(m.projectedSpend, currency)}`
                      : '—'}
                </div>

                <div className="mt-1 text-xs text-slate-500 truncate">
                  {m.actualSpend !== null
                    ? `Actual (${m.actualYearMonth})`
                    : m.projectedSpend > 0
                      ? 'Projected'
                      : 'No data'}
                </div>

                <div className="mt-2.5 flex items-center gap-1">
                  {accounts.map((acc) => {
                    const covered = m.accountIdsCovered.includes(acc.id);
                    return (
                      <span
                        key={acc.id}
                        title={`${acc.name}: ${covered ? 'Uploaded' : 'Missing'}`}
                        className={`h-1.5 flex-1 rounded-sm ${
                          covered ? 'bg-teal-600' : 'bg-slate-200'
                        }`}
                      />
                    );
                  })}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Connected Account Profiles */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Configured Bank &amp; Card Accounts
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Customize your three accounts (and add last-4 digits) so PDF uploads automatically route to the right account.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddAccount((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Account
          </button>
        </div>

        {showAddAccount && (
          <form
            onSubmit={handleAddAccount}
            className="mb-5 p-4 rounded-lg border border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Account Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g., Chase Sapphire"
                value={newAcc.name}
                onChange={(e) => setNewAcc({ ...newAcc, name: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Institution
              </label>
              <input
                type="text"
                placeholder="e.g., Chase"
                value={newAcc.institution}
                onChange={(e) => setNewAcc({ ...newAcc, institution: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Type
              </label>
              <select
                value={newAcc.accountType}
                onChange={(e) =>
                  setNewAcc({ ...newAcc, accountType: e.target.value as AccountType })
                }
                className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white"
              >
                <option value="checking">Current Account</option>
                <option value="credit_card">Credit Card</option>
                <option value="savings">Savings / Joint</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Last 4 Digits
              </label>
              <input
                type="text"
                maxLength={32}
                placeholder="8506 or IBAN"
                value={newAcc.lastFour}
                onChange={(e) => setNewAcc({ ...newAcc, lastFour: e.target.value })}
                className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-md bg-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-4 py-1.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setShowAddAccount(false)}
                className="px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {accounts.map((acc) => {
            const accStatements = statements.filter((s) => s.accountId === acc.id);
            const accSpend = accStatements.reduce((s, st) => s + st.totalOutflow, 0);
            const isEditing = editingAccId === acc.id;

            return (
              <div
                key={acc.id}
                className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-3"
              >
                {isEditing ? (
                  <div className="space-y-2.5">
                    <input
                      type="text"
                      value={editForm.name}
                      onChange={(e) =>
                        setEditForm({ ...editForm, name: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 text-sm font-medium border border-slate-200 rounded"
                      placeholder="Account name"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={editForm.institution}
                        onChange={(e) =>
                          setEditForm({ ...editForm, institution: e.target.value })
                        }
                        className="px-2.5 py-1.5 text-xs border border-slate-200 rounded"
                        placeholder="Institution"
                      />
                      <input
                        type="text"
                        maxLength={32}
                        value={editForm.lastFour}
                        onChange={(e) =>
                          setEditForm({ ...editForm, lastFour: e.target.value })
                        }
                        className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded"
                        placeholder="Last 4 (e.g. 8506)"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={editForm.accountType}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            accountType: e.target.value as AccountType,
                          })
                        }
                        className="px-2.5 py-1 text-xs border border-slate-200 rounded bg-white"
                      >
                        <option value="checking">Current Account</option>
                        <option value="credit_card">Credit Card</option>
                        <option value="savings">Savings / Joint</option>
                        <option value="other">Other</option>
                      </select>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => saveEdit(acc.id)}
                          className="p-1.5 text-teal-700 hover:bg-teal-50 rounded"
                          aria-label="Save account"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingAccId(null)}
                          className="p-1.5 text-slate-500 hover:bg-slate-100 rounded"
                          aria-label="Cancel edit"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 truncate">
                          {acc.name}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {acc.institution} · {accountTypeLabel(acc.accountType)}
                          {acc.lastFour ? ` · •••• ${acc.lastFour}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => startEdit(acc)}
                        aria-label={`Edit ${acc.name}`}
                        className="p-1.5 text-slate-400 hover:text-slate-700 rounded transition-colors shrink-0"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="pt-2 border-t border-slate-100 space-y-1">
                      <div className="flex items-baseline justify-between">
                        <span className="text-xs text-slate-500">
                          {accStatements.length}{' '}
                          {accStatements.length === 1 ? 'statement' : 'statements'}
                        </span>
                        <span className="text-sm font-mono font-medium text-slate-900 tabular-nums">
                          {formatCurrency(accSpend, currency)}
                        </span>
                      </div>
                      {(notedTransfersByAcc.get(acc.id) ?? 0) > 0 && (
                        <div className="flex items-baseline justify-between text-[11px] text-slate-400">
                          <span>Noted transfers/debts (excluded)</span>
                          <span className="font-mono tabular-nums">
                            {formatCurrency(notedTransfersByAcc.get(acc.id) ?? 0, currency)}
                          </span>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Uploaded PDF Statements History */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Uploaded Statements
          </h2>
          <span className="text-xs text-slate-500">
            Use the Account dropdown on any row to move a statement between your accounts
          </span>
        </div>

        {statements.length === 0 ? (
          <div className="py-10 text-center border border-dashed border-slate-200 rounded-lg bg-slate-50/50">
            <p className="text-sm font-medium text-slate-700">
              No bank statements uploaded yet
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Upload your first monthly PDF statement above to extract transactions and start building your forecast.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4">Month</th>
                  <th className="py-2.5 pr-4">Account</th>
                  <th className="py-2.5 pr-4">Bank &amp; File</th>
                  <th className="py-2.5 pr-4 text-right">Transactions</th>
                  <th className="py-2.5 pr-4 text-right">Outflow</th>
                  <th className="py-2.5 pr-4 text-right">Inflow</th>
                  <th className="py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {statements.map((stmt) => {
                  const acc = accMap.get(stmt.accountId);
                  return (
                    <tr key={stmt.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-800 whitespace-nowrap">
                        {formatYearMonth(stmt.statementMonth)}
                      </td>
                      <td className="py-2.5 pr-4">
                        <select
                          value={stmt.accountId}
                          onChange={(e) =>
                            onReassignStatementAccount(stmt.id, e.target.value)
                          }
                          aria-label={`Account for ${stmt.filename}`}
                          className="px-2 py-1 text-xs font-medium border border-slate-200 rounded bg-white text-slate-800"
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2.5 pr-4 min-w-[200px]">
                        <div className="font-medium text-slate-900 truncate max-w-[260px]">
                          {stmt.bankName} · {acc?.name || stmt.accountLabel}
                        </div>
                        <div className="text-xs text-slate-500 truncate max-w-[260px]">
                          {stmt.filename}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {stmt.transactionCount}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono text-slate-900 tabular-nums">
                        <div>{formatCurrency(stmt.totalOutflow, stmt.currency || currency)}</div>
                        {(notedTransfersByStmt.get(stmt.id) ?? 0) > 0 && (
                          <div className="text-[10px] font-sans text-slate-400">
                            Noted transfers:{' '}
                            <span className="font-mono">
                              {formatCurrency(
                                notedTransfersByStmt.get(stmt.id) ?? 0,
                                stmt.currency || currency
                              )}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono text-emerald-700 tabular-nums">
                        {formatCurrency(stmt.totalInflow, stmt.currency || currency)}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => onDeleteStatement(stmt.id)}
                          aria-label={`Delete statement ${stmt.filename}`}
                          className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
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
    </div>
  );
};
