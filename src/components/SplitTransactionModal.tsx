import React, { useEffect, useMemo, useState } from 'react';
import { Merge, Plus, Split, Trash2, X } from 'lucide-react';
import type {
  BankAccount,
  CategoryDefinition,
  CategoryKind,
  Transaction,
} from '../types/ledger';
import { formatCurrency } from '../utils/format';

interface SplitLineDraft {
  id: string;
  category: string;
  amountText: string;
  notes: string;
}

interface SplitTransactionModalProps {
  tx: Transaction | null;
  allTransactions: Transaction[];
  categories: CategoryDefinition[];
  accounts: BankAccount[];
  currency: string;
  onClose: () => void;
  onAddCategory: (cat: {
    name: string;
    kind: CategoryKind;
    monthlyBudget: number | null;
    description: string;
  }) => Promise<void>;
  onConfirmSplit: (params: {
    sourceTxIds: string[];
    templateTx: Transaction;
    splitGroupId: string;
    totalAmount: number;
    parts: Array<{ category: string; amount: number; notes?: string }>;
  }) => Promise<void>;
  onMergeSplit: (params: {
    splitGroupId: string;
    category: string;
  }) => Promise<void>;
}

const NEW_CAT_SENTINEL = '__split_add_new_category__';

function toCents(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export const SplitTransactionModal: React.FC<SplitTransactionModalProps> = ({
  tx,
  allTransactions,
  categories,
  accounts,
  currency,
  onClose,
  onAddCategory,
  onConfirmSplit,
  onMergeSplit,
}) => {
  const [lines, setLines] = useState<SplitLineDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [addingCatForLineId, setAddingCatForLineId] = useState<string | null>(null);
  const [newCatName, setNewCatName] = useState('');
  const [newCatError, setNewCatError] = useState<string | null>(null);
  const [creatingCat, setCreatingCat] = useState(false);

  const groupMembers = useMemo(() => {
    if (!tx) return [];
    if (tx.splitGroupId) {
      const siblings = allTransactions.filter(
        (t) => t.splitGroupId === tx.splitGroupId
      );
      if (siblings.length >= 2) return siblings;
    }
    return [tx];
  }, [tx, allTransactions]);

  const isEditingExistingSplit = groupMembers.length >= 2;

  const originalTotalCents = useMemo(() => {
    if (!tx) return 0;
    if (isEditingExistingSplit) {
      return groupMembers.reduce((sum, item) => sum + toCents(item.amount), 0);
    }
    return toCents(tx.amount);
  }, [tx, isEditingExistingSplit, groupMembers]);

  const originalTotal = fromCents(originalTotalCents);

  const fallbackSecondaryCategory = useMemo(() => {
    if (!tx || categories.length === 0) return tx?.category || 'Other';
    const otherCat = categories.find(
      (c) => c.name !== tx.category && c.kind !== 'income' && c.kind !== 'transfer'
    );
    return otherCat?.name ?? tx.category;
  }, [tx, categories]);

  useEffect(() => {
    if (!tx) {
      setLines([]);
      setError(null);
      setAddingCatForLineId(null);
      setNewCatName('');
      setNewCatError(null);
      return;
    }

    setError(null);
    setAddingCatForLineId(null);
    setNewCatName('');
    setNewCatError(null);

    if (isEditingExistingSplit) {
      setLines(
        groupMembers.map((member, idx) => ({
          id: member.id || `line_${idx}`,
          category: member.category,
          amountText: (Math.round(member.amount * 100) / 100).toFixed(2),
          notes: member.notes ?? '',
        }))
      );
      return;
    }

    const totalCents = toCents(tx.amount);
    const firstCents = Math.floor(totalCents / 2);
    const secondCents = totalCents - firstCents;
    setLines([
      {
        id: 'line_1',
        category: tx.category,
        amountText: fromCents(firstCents).toFixed(2),
        notes: tx.notes ?? '',
      },
      {
        id: 'line_2',
        category: fallbackSecondaryCategory,
        amountText: fromCents(secondCents).toFixed(2),
        notes: '',
      },
    ]);
  }, [tx, isEditingExistingSplit, groupMembers, fallbackSecondaryCategory]);

  if (!tx) return null;

  const accountName =
    accounts.find((a) => a.id === tx.accountId)?.name || 'Account';

  const allocatedCents = lines.reduce((sum, line) => {
    const parsed = Number(line.amountText);
    return sum + (Number.isFinite(parsed) && parsed > 0 ? toCents(parsed) : 0);
  }, 0);
  const remainingCents = originalTotalCents - allocatedCents;
  const isMatched =
    remainingCents === 0 &&
    lines.length >= 2 &&
    lines.every((line) => {
      const val = Number(line.amountText);
      return Number.isFinite(val) && toCents(val) > 0 && Boolean(line.category);
    });

  const handleSplitEqually = () => {
    if (lines.length < 2) return;
    const count = lines.length;
    const base = Math.floor(originalTotalCents / count);
    let remainder = originalTotalCents - base * count;
    setLines((prev) =>
      prev.map((line, idx) => {
        const extra = idx === prev.length - 1 ? remainder : 0;
        if (idx === prev.length - 1) remainder = 0;
        return {
          ...line,
          amountText: fromCents(base + extra).toFixed(2),
        };
      })
    );
    setError(null);
  };

  const handleAddLine = () => {
    const defaultCents = remainingCents > 0 ? remainingCents : 0;
    setLines((prev) => [
      ...prev,
      {
        id: `line_${Date.now()}_${prev.length + 1}`,
        category: fallbackSecondaryCategory,
        amountText: defaultCents > 0 ? fromCents(defaultCents).toFixed(2) : '',
        notes: '',
      },
    ]);
    setError(null);
  };

  const handleRemoveLine = (lineId: string) => {
    if (lines.length <= 2) return;
    setLines((prev) => prev.filter((l) => l.id !== lineId));
    if (addingCatForLineId === lineId) {
      setAddingCatForLineId(null);
    }
    setError(null);
  };

  const handleFillRemainingOnLine = (lineId: string) => {
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        const currentCents = toCents(Number(line.amountText) || 0);
        const nextCents = Math.max(1, currentCents + remainingCents);
        return {
          ...line,
          amountText: fromCents(nextCents).toFixed(2),
        };
      })
    );
    setError(null);
  };

  const handleCategoryDropdown = (lineId: string, value: string) => {
    if (value === NEW_CAT_SENTINEL) {
      setAddingCatForLineId(lineId);
      setNewCatName('');
      setNewCatError(null);
      return;
    }
    setLines((prev) =>
      prev.map((l) => (l.id === lineId ? { ...l, category: value } : l))
    );
  };

  const handleCreateInlineCategory = async (lineId: string) => {
    const clean = newCatName.trim();
    if (!clean) return;
    setCreatingCat(true);
    setNewCatError(null);
    try {
      const existing = categories.find(
        (c) => c.name.toLowerCase() === clean.toLowerCase()
      );
      let resolvedName = existing?.name;
      if (!resolvedName) {
        await onAddCategory({
          name: clean,
          kind: 'discretionary',
          monthlyBudget: null,
          description: `Custom category for ${tx.merchant}`,
        });
        resolvedName = clean;
      }
      setLines((prev) =>
        prev.map((l) => (l.id === lineId ? { ...l, category: resolvedName! } : l))
      );
      setAddingCatForLineId(null);
      setNewCatName('');
    } catch (err) {
      setNewCatError(
        err instanceof Error ? err.message : 'Unable to create category.'
      );
    } finally {
      setCreatingCat(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lines.length < 2) {
      setError('A split entry must have at least 2 lines.');
      return;
    }

    const parsedParts: Array<{ category: string; amount: number; notes?: string }> = [];
    for (const line of lines) {
      const cents = toCents(Number(line.amountText));
      if (!Number.isFinite(cents) || cents <= 0) {
        setError('Each split line needs an amount greater than 0.00.');
        return;
      }
      if (!line.category) {
        setError('Select a category for every split line.');
        return;
      }
      const trimmedNote = line.notes.trim();
      parsedParts.push({
        category: line.category,
        amount: fromCents(cents),
        notes: trimmedNote ? trimmedNote.slice(0, 240) : undefined,
      });
    }

    const sumCents = parsedParts.reduce((s, p) => s + toCents(p.amount), 0);
    if (sumCents !== originalTotalCents) {
      setError(
        `Split prices must add up to exactly ${formatCurrency(originalTotal, currency)}.`
      );
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onConfirmSplit({
        sourceTxIds: groupMembers.map((m) => m.id),
        templateTx: tx,
        splitGroupId: tx.splitGroupId || `split_${crypto.randomUUID()}`,
        totalAmount: originalTotal,
        parts: parsedParts,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save split entry.');
    } finally {
      setSaving(false);
    }
  };

  const handleMergeBack = async () => {
    if (!tx.splitGroupId) return;
    setSaving(true);
    setError(null);
    try {
      await onMergeSplit({
        splitGroupId: tx.splitGroupId,
        category: lines[0]?.category || tx.category,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not merge split entry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45"
      role="dialog"
      aria-modal="true"
      aria-labelledby="split-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-xl w-full p-5 sm:p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="split-modal-title"
              className="text-base font-display font-semibold text-slate-900 flex items-center gap-2"
            >
              <Split className="w-4 h-4 text-teal-700 shrink-0" />
              <span>{isEditingExistingSplit ? 'Edit Split Entry' : 'Split Entry by Price & Category'}</span>
            </h2>
            <p className="text-xs text-slate-600 mt-1 truncate">
              <span className="font-medium text-slate-900">{tx.merchant}</span> ·{' '}
              <span className="font-mono">{tx.date}</span> · {accountName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close split dialog"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Original Total & Quick Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div>
            <div className="text-[11px] text-slate-500">Original Entry Total</div>
            <div className="text-lg font-mono font-bold text-slate-900 tabular-nums">
              {tx.type === 'credit' ? '+' : ''}
              {formatCurrency(originalTotal, currency)}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSplitEqually}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap"
            >
              Split Equally
            </button>
            <button
              type="button"
              onClick={handleAddLine}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Split Line
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-3">
          <div className="space-y-2.5">
            {lines.map((line, index) => {
              const isAddingCat = addingCatForLineId === line.id;
              const lineCents = toCents(Number(line.amountText) || 0);
              const pct =
                originalTotalCents > 0
                  ? Math.round((lineCents / originalTotalCents) * 100)
                  : 0;

              return (
                <div
                  key={line.id}
                  className="p-3 rounded-xl border border-slate-200 bg-white space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-semibold text-slate-500">
                      Part {index + 1} · {pct}%
                    </span>
                    <div className="flex items-center gap-2">
                      {remainingCents !== 0 && (
                        <button
                          type="button"
                          onClick={() => handleFillRemainingOnLine(line.id)}
                          className="text-[11px] font-medium text-teal-700 hover:underline"
                        >
                          {remainingCents > 0
                            ? `Add ${formatCurrency(fromCents(remainingCents), currency)}`
                            : 'Match total'}
                        </button>
                      )}
                      {lines.length > 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(line.id)}
                          aria-label={`Remove part ${index + 1}`}
                          className="p-1 text-slate-400 hover:text-red-600 rounded transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-5">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Category
                      </label>
                      <select
                        value={isAddingCat ? NEW_CAT_SENTINEL : line.category}
                        onChange={(e) =>
                          handleCategoryDropdown(line.id, e.target.value)
                        }
                        aria-label={`Category for part ${index + 1}`}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                        <option value={NEW_CAT_SENTINEL}>+ Add new category...</option>
                      </select>
                    </div>

                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Price ({currency})
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={line.amountText}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id ? { ...l, amountText: val } : l
                            )
                          );
                          setError(null);
                        }}
                        aria-label={`Price for part ${index + 1}`}
                        className="w-full px-2.5 py-1.5 text-xs font-mono text-right border border-slate-200 rounded-md bg-white text-slate-900 tabular-nums"
                      />
                    </div>

                    <div className="sm:col-span-4">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Note (optional)
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Groceries, Plants"
                        maxLength={120}
                        value={line.notes}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id ? { ...l, notes: val } : l
                            )
                          );
                        }}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                      />
                    </div>
                  </div>

                  {isAddingCat && (
                    <div className="pt-1 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={newCatName}
                        onChange={(e) => setNewCatName(e.target.value)}
                        placeholder="New category name"
                        autoFocus
                        className="px-2.5 py-1 text-xs border border-teal-500 rounded-md bg-white text-slate-900 flex-1 min-w-[140px]"
                      />
                      <button
                        type="button"
                        disabled={!newCatName.trim() || creatingCat}
                        onClick={() => void handleCreateInlineCategory(line.id)}
                        className="px-3 py-1 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md whitespace-nowrap"
                      >
                        {creatingCat ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddingCatForLineId(null);
                          setNewCatName('');
                          setNewCatError(null);
                        }}
                        className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800"
                      >
                        Cancel
                      </button>
                      {newCatError && (
                        <span className="w-full text-[11px] text-red-600">
                          {newCatError}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Allocation Balance Strip */}
          <div
            className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
              isMatched
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="font-mono tabular-nums">
              Allocated:{' '}
              <strong>{formatCurrency(fromCents(allocatedCents), currency)}</strong>{' '}
              / {formatCurrency(originalTotal, currency)}
            </div>
            <div className="font-mono font-semibold tabular-nums">
              {remainingCents === 0
                ? 'Totals match'
                : remainingCents > 0
                  ? `${formatCurrency(fromCents(remainingCents), currency)} left to assign`
                  : `${formatCurrency(fromCents(Math.abs(remainingCents)), currency)} over total`}
            </div>
          </div>

          {error && (
            <p className="text-xs text-red-600 font-medium">{error}</p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            {isEditingExistingSplit && tx.splitGroupId ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleMergeBack()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-50"
              >
                <Merge className="w-3.5 h-3.5" />
                Merge back to 1 entry
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">
                Original merchant history is preserved on all split parts.
              </span>
            )}

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isMatched || saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-lg transition-colors"
              >
                <Split className="w-3.5 h-3.5" />
                {saving
                  ? 'Saving...'
                  : `Save Split (${lines.length} parts)`}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
