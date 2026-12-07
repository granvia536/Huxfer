import React, { useMemo, useState } from 'react';
import { ArrowRight, Calendar, PieChart, Upload } from 'lucide-react';
import type { BankAccount, CategoryDefinition, Transaction } from '../types/ledger';
import { getCurrentYearMonth } from '../services/localLedger';
import {
  formatCurrency,
  formatWholeCurrency,
  formatYearMonth,
  getTxMonth,
} from '../utils/format';

interface MonthlySpendingPieSectionProps {
  transactions: Transaction[];
  accounts: BankAccount[];
  categories: CategoryDefinition[];
  currency: string;
  selectedAccountId: string | 'all';
  onSelectAccountId: (id: string | 'all') => void;
  onOpenMonthlyExpenses: (yearMonth: string) => void;
  onScrollToUpload: () => void;
}

interface SliceDatum {
  category: string;
  amount: number;
  share: number;
  count: number;
  color: string;
  topMerchant: string | null;
  topMerchantAmount: number;
  startAngle: number;
  endAngle: number;
}

const DISTINCT_FALLBACK_COLORS = [
  '#0F766E',
  '#2563EB',
  '#D97706',
  '#E11D48',
  '#7C3AED',
  '#059669',
  '#EA580C',
  '#0891B2',
  '#4F46E5',
  '#BE185D',
  '#65A30D',
  '#475569',
];

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeDonutArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const outerStart = polarToCartesian(cx, cy, outerR, startAngle);
  const outerEnd = polarToCartesian(cx, cy, outerR, endAngle);
  const innerEnd = polarToCartesian(cx, cy, innerR, endAngle);
  const innerStart = polarToCartesian(cx, cy, innerR, startAngle);
  const largeArcFlag = endAngle - startAngle > 180 ? '1' : '0';

  return [
    'M',
    outerStart.x.toFixed(3),
    outerStart.y.toFixed(3),
    'A',
    outerR,
    outerR,
    0,
    largeArcFlag,
    1,
    outerEnd.x.toFixed(3),
    outerEnd.y.toFixed(3),
    'L',
    innerEnd.x.toFixed(3),
    innerEnd.y.toFixed(3),
    'A',
    innerR,
    innerR,
    0,
    largeArcFlag,
    0,
    innerStart.x.toFixed(3),
    innerStart.y.toFixed(3),
    'Z',
  ].join(' ');
}

export const MonthlySpendingPieSection: React.FC<MonthlySpendingPieSectionProps> = ({
  transactions,
  accounts,
  categories,
  currency,
  selectedAccountId,
  onSelectAccountId,
  onOpenMonthlyExpenses,
  onScrollToUpload,
}) => {
  const currentMonth = useMemo(() => getCurrentYearMonth(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.name, c])),
    [categories]
  );

  const scopedTransactions = useMemo(
    () =>
      transactions.filter((t) =>
        selectedAccountId === 'all' ? true : t.accountId === selectedAccountId
      ),
    [transactions, selectedAccountId]
  );

  // Build totals per uploaded month descending so past month selectors show totals
  const monthTotalsMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of scopedTransactions) {
      if (tx.type !== 'debit') continue;
      const cat = categoryMap.get(tx.category);
      if (cat?.kind === 'income' || cat?.kind === 'transfer') continue;
      const ym = getTxMonth(tx);
      if (!/^\d{4}-\d{2}$/.test(ym)) continue;
      map.set(ym, (map.get(ym) ?? 0) + tx.amount);
    }
    return map;
  }, [scopedTransactions, categoryMap]);

  const pastMonthsDesc = useMemo(() => {
    const months = new Set<string>();
    for (const tx of scopedTransactions) {
      const ym = getTxMonth(tx);
      if (/^\d{4}-\d{2}$/.test(ym) && ym !== currentMonth) {
        months.add(ym);
      }
    }
    return Array.from(months).sort().reverse();
  }, [scopedTransactions, currentMonth]);

  const monthOptionsDesc = useMemo(
    () => [currentMonth, ...pastMonthsDesc],
    [currentMonth, pastMonthsDesc]
  );

  // Active month dataset
  const monthBreakdown = useMemo(() => {
    const monthTx = scopedTransactions.filter((t) => getTxMonth(t) === selectedMonth);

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

    const totalSpending =
      Math.round(spendingTx.reduce((s, t) => s + t.amount, 0) * 100) / 100;

    const grouped = new Map<
      string,
      { amount: number; count: number; merchantTotals: Map<string, number> }
    >();

    for (const tx of spendingTx) {
      const entry = grouped.get(tx.category) ?? {
        amount: 0,
        count: 0,
        merchantTotals: new Map<string, number>(),
      };
      entry.amount += tx.amount;
      entry.count += 1;
      entry.merchantTotals.set(
        tx.merchant,
        (entry.merchantTotals.get(tx.merchant) ?? 0) + tx.amount
      );
      grouped.set(tx.category, entry);
    }

    const sortedRaw = Array.from(grouped.entries())
      .map(([category, info]) => {
        let topMerchant: string | null = null;
        let topMerchantAmount = 0;
        for (const [m, amt] of info.merchantTotals.entries()) {
          if (amt > topMerchantAmount) {
            topMerchantAmount = amt;
            topMerchant = m;
          }
        }
        return {
          category,
          amount: Math.round(info.amount * 100) / 100,
          count: info.count,
          topMerchant,
          topMerchantAmount: Math.round(topMerchantAmount * 100) / 100,
        };
      })
      .sort((a, b) => b.amount - a.amount);

    const usedColors = new Set<string>();
    let fallbackIdx = 0;

    let currentAngle = 0;
    const slices: SliceDatum[] = sortedRaw.map((item) => {
      const rawColor = categoryMap.get(item.category)?.color;
      let color = rawColor && /^#[0-9A-Fa-f]{6}$/.test(rawColor) ? rawColor : '';
      if (!color || usedColors.has(color.toLowerCase())) {
        while (
          fallbackIdx < DISTINCT_FALLBACK_COLORS.length &&
          usedColors.has(DISTINCT_FALLBACK_COLORS[fallbackIdx].toLowerCase())
        ) {
          fallbackIdx += 1;
        }
        color =
          DISTINCT_FALLBACK_COLORS[fallbackIdx % DISTINCT_FALLBACK_COLORS.length];
        fallbackIdx += 1;
      }
      usedColors.add(color.toLowerCase());

      const share = totalSpending > 0 ? item.amount / totalSpending : 0;
      const sweep = share * 360;
      const startAngle = currentAngle;
      const endAngle = currentAngle + sweep;
      currentAngle = endAngle;

      return {
        ...item,
        share,
        color,
        startAngle,
        endAngle,
      };
    });

    return {
      totalSpending,
      incomeTotal: Math.round(incomeTotal * 100) / 100,
      txCount: spendingTx.length,
      slices,
    };
  }, [scopedTransactions, selectedMonth, categoryMap]);

  const focusedSlice = useMemo(() => {
    if (!activeCategory) return null;
    return monthBreakdown.slices.find((s) => s.category === activeCategory) ?? null;
  }, [activeCategory, monthBreakdown.slices]);

  const isCurrentMonthSelected = selectedMonth === currentMonth;
  const activeAccountLabel =
    selectedAccountId === 'all'
      ? 'All accounts'
      : accounts.find((a) => a.id === selectedAccountId)?.name ?? 'Account';

  // Quick month tabs: This Month + up to 3 most recent past months
  const quickMonths = useMemo(() => {
    return [currentMonth, ...pastMonthsDesc.slice(0, 3)];
  }, [currentMonth, pastMonthsDesc]);

  return (
    <section
      aria-label="Monthly spending pie chart"
      className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
    >
      {/* Top Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <PieChart className="w-4 h-4 text-teal-700 shrink-0" />
            <h2 className="text-lg font-display font-semibold text-slate-900 tracking-tight">
              {isCurrentMonthSelected
                ? "This Month's Spending So Far"
                : `${formatYearMonth(selectedMonth)} Spending`}
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {formatYearMonth(selectedMonth)} · {activeAccountLabel} ·{' '}
            <span className="font-mono tabular-nums">
              {monthBreakdown.txCount}{' '}
              {monthBreakdown.txCount === 1 ? 'expense entry' : 'expense entries'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="pie-account-filter">
            Filter by account
          </label>
          <select
            id="pie-account-filter"
            value={selectedAccountId}
            onChange={(e) => {
              onSelectAccountId(e.target.value);
              setActiveCategory(null);
            }}
            className="text-xs bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700 whitespace-nowrap"
          >
            <option value="all">All Accounts</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name}
                {acc.lastFour ? ` ••${acc.lastFour}` : ''}
              </option>
            ))}
          </select>

          <label className="sr-only" htmlFor="pie-month-select">
            Select month
          </label>
          <div className="relative inline-flex items-center">
            <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <select
              id="pie-month-select"
              value={selectedMonth}
              onChange={(e) => {
                setSelectedMonth(e.target.value);
                setActiveCategory(null);
              }}
              className="text-xs bg-white border border-slate-300 rounded-lg pl-7 pr-3 py-1.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700 whitespace-nowrap"
            >
              {monthOptionsDesc.map((ym) => {
                const amt = monthTotalsMap.get(ym);
                const suffix =
                  ym === currentMonth
                    ? ' (This Month)'
                    : typeof amt === 'number' && amt > 0
                      ? ` · ${formatWholeCurrency(amt, currency)}`
                      : '';
                return (
                  <option key={ym} value={ym}>
                    {formatYearMonth(ym)}
                    {suffix}
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      </div>

      {/* Quick Month Switcher Bar */}
      {pastMonthsDesc.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 pb-3">
          {quickMonths.map((ym) => {
            const active = selectedMonth === ym;
            const amt = monthTotalsMap.get(ym) ?? 0;
            return (
              <button
                key={ym}
                type="button"
                onClick={() => {
                  setSelectedMonth(ym);
                  setActiveCategory(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-teal-50 border-teal-300 text-teal-900 font-semibold'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span>
                  {ym === currentMonth
                    ? `This Month (${formatYearMonth(ym)})`
                    : formatYearMonth(ym)}
                </span>
                {amt > 0 && (
                  <span className="font-mono tabular-nums text-[11px] opacity-80">
                    {formatWholeCurrency(amt, currency)}
                  </span>
                )}
              </button>
            );
          })}
          {pastMonthsDesc.length > 3 && (
            <span className="text-[11px] text-slate-400 pl-1 whitespace-nowrap">
              +{pastMonthsDesc.length - 3} earlier in dropdown
            </span>
          )}
        </div>
      )}

      {/* Main Chart + Legend Body */}
      {monthBreakdown.slices.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center py-2">
          <div className="md:col-span-5 flex justify-center">
            <div className="relative w-52 h-52 flex items-center justify-center">
              <svg viewBox="0 0 220 220" className="w-full h-full">
                <circle
                  cx="110"
                  cy="110"
                  r="82"
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth="28"
                  strokeDasharray="6 6"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6">
                <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
                  {formatYearMonth(selectedMonth)}
                </span>
                <span className="mt-1 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                  {formatCurrency(0, currency)}
                </span>
                <span className="mt-0.5 text-[11px] text-slate-500">
                  No expenses yet
                </span>
              </div>
            </div>
          </div>

          <div className="md:col-span-7 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {isCurrentMonthSelected
                  ? `No spending entries recorded for ${formatYearMonth(currentMonth)} yet`
                  : `No spending entries recorded for ${formatYearMonth(selectedMonth)}`}
              </h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Upload your latest Santander statement PDF below to populate{' '}
                {formatYearMonth(selectedMonth)}'s spending pie chart, or switch to a past
                month to inspect previous spending breakdowns.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onScrollToUpload}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload {formatYearMonth(selectedMonth)} PDF
              </button>

              {pastMonthsDesc.slice(0, 2).map((ym) => (
                <button
                  key={ym}
                  type="button"
                  onClick={() => setSelectedMonth(ym)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <span>View {formatYearMonth(ym)}</span>
                  {(monthTotalsMap.get(ym) ?? 0) > 0 && (
                    <span className="font-mono tabular-nums text-slate-500">
                      ({formatWholeCurrency(monthTotalsMap.get(ym) ?? 0, currency)})
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* Interactive SVG Donut/Pie Chart */}
          <div className="lg:col-span-5 flex flex-col items-center">
            <div className="relative w-64 h-64 sm:w-72 sm:h-72">
              <svg
                viewBox="0 0 260 260"
                className="w-full h-full overflow-visible"
                role="img"
                aria-label={`${formatYearMonth(selectedMonth)} spending breakdown by category`}
              >
                {monthBreakdown.slices.map((slice) => {
                  const isFocused = focusedSlice?.category === slice.category;
                  const dimmed = focusedSlice !== null && !isFocused;
                  const outerR = isFocused ? 114 : 106;
                  const innerR = 62;

                  // Single 100% category slice edge case
                  if (slice.share >= 0.9999) {
                    return (
                      <circle
                        key={slice.category}
                        cx="130"
                        cy="130"
                        r={(outerR + innerR) / 2}
                        fill="none"
                        stroke={slice.color}
                        strokeWidth={outerR - innerR}
                        className="cursor-pointer transition-all duration-150"
                        onMouseEnter={() => setActiveCategory(slice.category)}
                        onMouseLeave={() => setActiveCategory(null)}
                        onClick={() =>
                          setActiveCategory((prev) =>
                            prev === slice.category ? null : slice.category
                          )
                        }
                      >
                        <title>
                          {slice.category}: {formatCurrency(slice.amount, currency)} (100%)
                        </title>
                      </circle>
                    );
                  }

                  const pad = monthBreakdown.slices.length > 1 ? 0.8 : 0;
                  const start = slice.startAngle + pad / 2;
                  const end = Math.max(start + 0.5, slice.endAngle - pad / 2);

                  return (
                    <path
                      key={slice.category}
                      d={describeDonutArc(130, 130, outerR, innerR, start, end)}
                      fill={slice.color}
                      opacity={dimmed ? 0.35 : 1}
                      className="cursor-pointer transition-all duration-150"
                      onMouseEnter={() => setActiveCategory(slice.category)}
                      onMouseLeave={() => setActiveCategory(null)}
                      onClick={() =>
                        setActiveCategory((prev) =>
                          prev === slice.category ? null : slice.category
                        )
                      }
                    >
                      <title>
                        {slice.category}: {formatCurrency(slice.amount, currency)} (
                        {(slice.share * 100).toFixed(1)}%)
                      </title>
                    </path>
                  );
                })}
              </svg>

              {/* Center Total / Focused Slice Readout */}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-10">
                <span className="text-[11px] font-medium text-slate-500 truncate max-w-[116px]">
                  {focusedSlice ? focusedSlice.category : 'Total Spending'}
                </span>
                <span className="mt-0.5 text-xl sm:text-2xl font-mono font-bold text-slate-900 tabular-nums">
                  {formatWholeCurrency(
                    focusedSlice ? focusedSlice.amount : monthBreakdown.totalSpending,
                    currency
                  )}
                </span>
                <span className="mt-0.5 text-[11px] font-mono text-slate-500 tabular-nums">
                  {focusedSlice
                    ? `${(focusedSlice.share * 100).toFixed(1)}% · ${focusedSlice.count} tx`
                    : `${monthBreakdown.slices.length} categories`}
                </span>
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span>
                Inflow:{' '}
                <strong className="font-mono text-emerald-700 tabular-nums">
                  {formatWholeCurrency(monthBreakdown.incomeTotal, currency)}
                </strong>
              </span>
              <span>·</span>
              <span>
                Net:{' '}
                <strong
                  className={`font-mono tabular-nums ${
                    monthBreakdown.incomeTotal - monthBreakdown.totalSpending >= 0
                      ? 'text-emerald-700'
                      : 'text-slate-900'
                  }`}
                >
                  {formatWholeCurrency(
                    monthBreakdown.incomeTotal - monthBreakdown.totalSpending,
                    currency
                  )}
                </strong>
              </span>
            </div>
          </div>

          {/* Interactive Category Breakdown Legend */}
          <div className="lg:col-span-7 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500 pb-1">
              <span>Category breakdown (tap or hover slice to inspect)</span>
              <button
                type="button"
                onClick={() => onOpenMonthlyExpenses(selectedMonth)}
                className="inline-flex items-center gap-1 font-semibold text-teal-700 hover:underline whitespace-nowrap shrink-0"
              >
                <span>Open itemized list</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden max-h-[340px] overflow-y-auto">
              {monthBreakdown.slices.map((slice) => {
                const active = focusedSlice?.category === slice.category;
                const pct = slice.share * 100;
                return (
                  <button
                    key={slice.category}
                    type="button"
                    onMouseEnter={() => setActiveCategory(slice.category)}
                    onMouseLeave={() => setActiveCategory(null)}
                    onClick={() =>
                      setActiveCategory((prev) =>
                        prev === slice.category ? null : slice.category
                      )
                    }
                    className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                      active ? 'bg-slate-50' : 'bg-white hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: slice.color }}
                        />
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {slice.category}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                          {slice.count}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-200"
                            style={{
                              width: `${Math.max(2, pct)}%`,
                              backgroundColor: slice.color,
                            }}
                          />
                        </div>
                        {slice.topMerchant && (
                          <span className="hidden sm:inline text-[11px] text-slate-400 truncate max-w-[150px]">
                            Top: {slice.topMerchant}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-xs font-mono font-semibold text-slate-900 tabular-nums">
                        {formatCurrency(slice.amount, currency)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {pct.toFixed(1)}%
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
