import type {
  CategoryDefinition,
  CategoryForecast,
  ForecastReport,
  LedgerState,
  MonthlyCalendarPoint,
  RecurringMerchant,
  SavingsInsight,
  Transaction,
} from '../src/types/ledger.ts';

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTH_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function normalizeMerchantKey(name: string): string {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getTransactionMonth(tx: Transaction): string {
  if (typeof tx.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.date)) {
    return tx.date.slice(0, 7);
  }
  return tx.statementMonth;
}

function getCategoryMap(
  categories: CategoryDefinition[]
): Map<string, CategoryDefinition> {
  const map = new Map<string, CategoryDefinition>();
  for (const cat of categories) {
    map.set(cat.name, cat);
  }
  return map;
}

export function getSpendingTransactions(
  transactions: Transaction[],
  categories: CategoryDefinition[],
  _includeTransfers = false,
  selectedAccountId: string | 'all' = 'all'
): Transaction[] {
  const catMap = getCategoryMap(categories);
  return transactions.filter((t) => {
    if (selectedAccountId !== 'all' && t.accountId !== selectedAccountId) {
      return false;
    }
    if (t.type !== 'debit') return false;
    const cat = catMap.get(t.category);
    if (!cat) return true;
    if (cat.kind === 'income' || cat.kind === 'transfer') return false;
    return true;
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) * (v - mean), 0) / values.length;
  return Math.sqrt(variance);
}

export function detectRecurringMerchants(
  spendingTx: Transaction[],
  categories: CategoryDefinition[]
): RecurringMerchant[] {
  const catMap = getCategoryMap(categories);
  const byMerchant = new Map<
    string,
    {
      displayName: string;
      accountId: string;
      categoryCounts: Map<string, number>;
      byMonth: Map<string, number>;
      latestDate: string;
    }
  >();

  for (const tx of spendingTx) {
    const key = `${tx.accountId}::${normalizeMerchantKey(tx.merchant)}`;
    const norm = normalizeMerchantKey(tx.merchant);
    if (!norm || norm.length < 2) continue;
    let entry = byMerchant.get(key);
    if (!entry) {
      entry = {
        displayName: tx.merchant,
        accountId: tx.accountId,
        categoryCounts: new Map(),
        byMonth: new Map(),
        latestDate: tx.date,
      };
      byMerchant.set(key, entry);
    }
    if (tx.date > entry.latestDate) {
      entry.latestDate = tx.date;
      entry.displayName = tx.merchant;
    }
    entry.categoryCounts.set(
      tx.category,
      (entry.categoryCounts.get(tx.category) ?? 0) + 1
    );
    const txMonth = getTransactionMonth(tx);
    entry.byMonth.set(
      txMonth,
      (entry.byMonth.get(txMonth) ?? 0) + tx.amount
    );
  }

  const recurring: RecurringMerchant[] = [];

  for (const entry of byMerchant.values()) {
    const months = Array.from(entry.byMonth.keys()).sort();
    if (months.length < 2) continue;

    const monthlyAmounts = months.map((m) => entry.byMonth.get(m) ?? 0);
    const avg =
      monthlyAmounts.reduce((s, v) => s + v, 0) / monthlyAmounts.length;
    const sd = stdDev(monthlyAmounts);
    const cv = avg > 0 ? sd / avg : 1;

    let topCategory = 'Other';
    let topCount = -1;
    for (const [cat, count] of entry.categoryCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        topCategory = cat;
      }
    }

    const catKind = catMap.get(topCategory)?.kind;
    const isFixedCategory =
      topCategory === 'Housing & Utilities' ||
      topCategory === 'Subscriptions' ||
      topCategory === 'Software' ||
      topCategory === 'Subscriptions & Software' ||
      topCategory === 'Insurance' ||
      topCategory === 'Bank Fees' ||
      topCategory === 'Insurance & Bank Fees' ||
      topCategory === 'IBI' ||
      topCategory === 'Taxes' ||
      catKind === 'transfer';

    if (cv <= 0.25 || (isFixedCategory && cv <= 0.45)) {
      const avgRounded = round2(avg);
      recurring.push({
        merchant: entry.displayName,
        category: topCategory,
        accountId: entry.accountId,
        averageAmount: avgRounded,
        minAmount: round2(Math.min(...monthlyAmounts)),
        maxAmount: round2(Math.max(...monthlyAmounts)),
        monthsDetected: months,
        annualizedCost: round2(avgRounded * 12),
        latestDate: entry.latestDate,
      });
    }
  }

  return recurring.sort((a, b) => b.averageAmount - a.averageAmount);
}

export function buildForecastReport(
  state: LedgerState,
  targetMonthIndex: number,
  includeTransfers = false,
  selectedAccountId: string | 'all' = 'all'
): ForecastReport {
  const safeTargetMonth =
    targetMonthIndex >= 1 && targetMonthIndex <= 12 ? targetMonthIndex : 1;
  const spendingTx = getSpendingTransactions(
    state.transactions,
    state.categories,
    includeTransfers,
    selectedAccountId
  );

  const filteredStatements = state.statements.filter((s) =>
    selectedAccountId === 'all' ? true : s.accountId === selectedAccountId
  );

  const recurringMerchants = detectRecurringMerchants(
    spendingTx,
    state.categories
  );
  const recurringByCategory = new Map<string, number>();
  for (const r of recurringMerchants) {
    recurringByCategory.set(
      r.category,
      (recurringByCategory.get(r.category) ?? 0) + r.averageAmount
    );
  }

  // Group spending & account coverage by YYYY-MM
  const monthTotals = new Map<string, number>();
  const monthCategoryTotals = new Map<string, Map<string, number>>();
  const monthAccountsMap = new Map<string, Set<string>>();
  const allYearMonthsSet = new Set<string>();

  for (const st of filteredStatements) {
    const hasTx = state.transactions.some((t) => t.statementId === st.id);
    if (!hasTx && /^\d{4}-\d{2}$/.test(st.statementMonth)) {
      allYearMonthsSet.add(st.statementMonth);
      let accSet = monthAccountsMap.get(st.statementMonth);
      if (!accSet) {
        accSet = new Set<string>();
        monthAccountsMap.set(st.statementMonth, accSet);
      }
      accSet.add(st.accountId);
    }
  }

  for (const tx of state.transactions) {
    if (selectedAccountId !== 'all' && tx.accountId !== selectedAccountId) {
      continue;
    }
    const txMonth = getTransactionMonth(tx);
    if (/^\d{4}-\d{2}$/.test(txMonth)) {
      allYearMonthsSet.add(txMonth);
      let accSet = monthAccountsMap.get(txMonth);
      if (!accSet) {
        accSet = new Set<string>();
        monthAccountsMap.set(txMonth, accSet);
      }
      accSet.add(tx.accountId);
    }
  }

  for (const tx of spendingTx) {
    const txMonth = getTransactionMonth(tx);
    if (/^\d{4}-\d{2}$/.test(txMonth)) {
      allYearMonthsSet.add(txMonth);
    }
    monthTotals.set(
      txMonth,
      (monthTotals.get(txMonth) ?? 0) + tx.amount
    );
    let catMap = monthCategoryTotals.get(txMonth);
    if (!catMap) {
      catMap = new Map<string, number>();
      monthCategoryTotals.set(txMonth, catMap);
    }
    catMap.set(tx.category, (catMap.get(tx.category) ?? 0) + tx.amount);
  }

  const allYearMonths = Array.from(allYearMonthsSet).sort();
  const recent3Months = allYearMonths.slice(-3);

  const monthlySpendValues = allYearMonths.map((ym) => monthTotals.get(ym) ?? 0);
  const annualAvgMonthly =
    monthlySpendValues.length > 0
      ? monthlySpendValues.reduce((s, v) => s + v, 0) / monthlySpendValues.length
      : 0;

  const totalRecurringBaseline = round2(
    recurringMerchants.reduce((s, r) => s + r.averageAmount, 0)
  );

  const calendarProfile: MonthlyCalendarPoint[] = [];
  for (let m = 1; m <= 12; m++) {
    const matchingYearMonths = allYearMonths.filter(
      (ym) => Number(ym.slice(5, 7)) === m
    );
    let actualSpend: number | null = null;
    let actualYearMonth: string | null = null;
    let projectedSpend = annualAvgMonthly;
    let accountIdsCovered: string[] = [];

    if (matchingYearMonths.length > 0) {
      actualYearMonth = matchingYearMonths[matchingYearMonths.length - 1];
      actualSpend = round2(monthTotals.get(actualYearMonth) ?? 0);
      accountIdsCovered = Array.from(
        monthAccountsMap.get(actualYearMonth) ?? []
      );
      const sameMonthAvg =
        matchingYearMonths.reduce(
          (s, ym) => s + (monthTotals.get(ym) ?? 0),
          0
        ) / matchingYearMonths.length;
      const recentAvg =
        recent3Months.length > 0
          ? recent3Months.reduce((s, ym) => s + (monthTotals.get(ym) ?? 0), 0) /
            recent3Months.length
          : annualAvgMonthly;
      projectedSpend = round2(
        allYearMonths.length < 4
          ? Math.max(totalRecurringBaseline, sameMonthAvg)
          : Math.max(totalRecurringBaseline, sameMonthAvg * 0.8 + recentAvg * 0.2)
      );
    } else if (allYearMonths.length > 0) {
      const recentAvg =
        recent3Months.length > 0
          ? recent3Months.reduce((s, ym) => s + (monthTotals.get(ym) ?? 0), 0) /
            recent3Months.length
          : annualAvgMonthly;
      projectedSpend = round2(Math.max(totalRecurringBaseline, recentAvg));
    } else {
      projectedSpend = 0;
    }

    calendarProfile.push({
      monthIndex: m,
      monthShort: MONTH_SHORT[m - 1],
      monthFull: MONTH_FULL[m - 1],
      actualSpend,
      actualYearMonth,
      projectedSpend,
      recurringBaseline: totalRecurringBaseline,
      seasonalIndex:
        annualAvgMonthly > 0
          ? round2(projectedSpend / annualAvgMonthly)
          : 1,
      hasStatement: matchingYearMonths.length > 0,
      accountsCoveredCount: accountIdsCovered.length,
      accountIdsCovered,
    });
  }

  const targetSameMonthYms = allYearMonths.filter(
    (ym) => Number(ym.slice(5, 7)) === safeTargetMonth
  );

  const activeCategories = state.categories.filter((c) => {
    if (c.kind === 'income' || c.kind === 'transfer') return false;
    return true;
  });

  const categoryBreakdown: CategoryForecast[] = [];
  for (const cat of activeCategories) {
    const perMonthValues = allYearMonths.map(
      (ym) => monthCategoryTotals.get(ym)?.get(cat.name) ?? 0
    );
    const trailingAvg =
      perMonthValues.length > 0
        ? perMonthValues.reduce((s, v) => s + v, 0) / perMonthValues.length
        : 0;
    const recentVals = recent3Months.map(
      (ym) => monthCategoryTotals.get(ym)?.get(cat.name) ?? 0
    );
    const recentAvg =
      recentVals.length > 0
        ? recentVals.reduce((s, v) => s + v, 0) / recentVals.length
        : trailingAvg;

    const sameMonthVals = targetSameMonthYms.map(
      (ym) => monthCategoryTotals.get(ym)?.get(cat.name) ?? 0
    );
    const historicalSameMonth =
      sameMonthVals.length > 0
        ? round2(
            sameMonthVals.reduce((s, v) => s + v, 0) / sameMonthVals.length
          )
        : null;

    const recurringPortion = round2(recurringByCategory.get(cat.name) ?? 0);

    let expectedAmount = 0;
    if (allYearMonths.length > 0) {
      if (historicalSameMonth !== null) {
        expectedAmount =
          allYearMonths.length < 4
            ? historicalSameMonth
            : historicalSameMonth * 0.8 + recentAvg * 0.2;
      } else {
        expectedAmount = recentAvg * 0.65 + trailingAvg * 0.35;
      }
      expectedAmount = Math.max(recurringPortion, expectedAmount);
    }

    const expectedRounded = round2(expectedAmount);
    const variablePortion = round2(Math.max(0, expectedRounded - recurringPortion));
    const nonZeroVals = perMonthValues.filter((v) => v > 0);
    const sd = stdDev(perMonthValues);
    const lowEstimate =
      allYearMonths.length > 1
        ? round2(Math.max(recurringPortion, expectedRounded - sd * 0.65))
        : round2(expectedRounded * 0.9);
    const highEstimate =
      allYearMonths.length > 1
        ? round2(
            Math.max(
              expectedRounded,
              Math.max(
                ...(nonZeroVals.length ? nonZeroVals : [0]),
                expectedRounded + sd * 0.65
              )
            )
          )
        : round2(expectedRounded * 1.12);

    if (
      expectedRounded > 0 ||
      trailingAvg > 0 ||
      cat.monthlyBudget !== null
    ) {
      categoryBreakdown.push({
        category: cat.name,
        kind: cat.kind,
        color: cat.color,
        expectedAmount: expectedRounded,
        recurringPortion,
        variablePortion,
        lowEstimate,
        highEstimate,
        budgetTarget: cat.monthlyBudget,
        historicalSameMonth,
        trailingAverage: round2(trailingAvg),
      });
    }
  }

  categoryBreakdown.sort((a, b) => b.expectedAmount - a.expectedAmount);

  const expectedTotalSpend = round2(
    categoryBreakdown.reduce((s, c) => s + c.expectedAmount, 0)
  );
  const recurringTotal = round2(
    categoryBreakdown.reduce((s, c) => s + c.recurringPortion, 0)
  );
  const variableTotal = round2(Math.max(0, expectedTotalSpend - recurringTotal));

  const overallSd = stdDev(monthlySpendValues);
  const lowEstimate =
    allYearMonths.length > 1
      ? round2(Math.max(recurringTotal, expectedTotalSpend - overallSd * 0.75))
      : round2(expectedTotalSpend * 0.9);
  const highEstimate =
    allYearMonths.length > 1
      ? round2(expectedTotalSpend + overallSd * 0.75)
      : round2(expectedTotalSpend * 1.12);

  const sameMonthPoint = calendarProfile[safeTargetMonth - 1];

  return {
    targetMonthIndex: safeTargetMonth,
    targetMonthName: MONTH_FULL[safeTargetMonth - 1],
    selectedAccountId,
    currency: state.currency,
    monthsUploadedCount: allYearMonths.length,
    expectedTotalSpend,
    recurringTotal,
    variableTotal,
    lowEstimate,
    highEstimate,
    sameMonthPriorActual: sameMonthPoint?.actualSpend ?? null,
    annualAverageMonthlySpend: round2(annualAvgMonthly),
    categoryBreakdown,
    calendarProfile,
    recurringMerchants,
  };
}

export function buildDeterministicInsights(
  state: LedgerState,
  includeTransfers = false,
  selectedAccountId: string | 'all' = 'all'
): SavingsInsight[] {
  const spendingTx = getSpendingTransactions(
    state.transactions,
    state.categories,
    includeTransfers,
    selectedAccountId
  );
  if (spendingTx.length === 0) return [];

  const insights: SavingsInsight[] = [];
  const allYearMonths = Array.from(
    new Set(spendingTx.map((t) => getTransactionMonth(t)))
  ).sort();
  const monthCount = Math.max(1, allYearMonths.length);

  // 1. Recurring subscriptions & memberships
  const recurring = detectRecurringMerchants(spendingTx, state.categories);
  const subscriptions = recurring.filter(
    (r) =>
      r.category === 'Subscriptions' ||
      r.category === 'Software' ||
      r.category === 'Subscriptions & Software' ||
      r.category === 'Telephone & Internet' ||
      r.category === 'Entertainment' ||
      r.category === 'Entertainment & Travel' ||
      r.averageAmount <= 85
  );
  if (subscriptions.length >= 2) {
    const totalMonthly = round2(
      subscriptions.reduce((s, r) => s + r.averageAmount, 0)
    );
    const potentialCut = round2(totalMonthly * 0.35);
    insights.push({
      id: 'det_subscriptions_bundle',
      title: `${subscriptions.length} recurring subscriptions totaling ${state.currency} ${totalMonthly.toFixed(0)}/mo`,
      category: 'Subscriptions',
      opportunityType: 'recurring_subscription',
      monthlyImpact: potentialCut,
      annualImpact: round2(potentialCut * 12),
      evidence: `Detected repeating monthly charges across ${monthCount} months including ${subscriptions
        .slice(0, 3)
        .map((s) => `${s.merchant} (${s.averageAmount.toFixed(2)}/mo)`)
        .join(', ')}.`,
      recommendation:
        'Audit unused or overlapping memberships across your accounts; trimming roughly a third of discretionary recurring plans saves substantial cash annually.',
      merchants: subscriptions.slice(0, 5).map((s) => s.merchant),
      status: 'open',
      source: 'deterministic',
    });
  }

  // 2. Category creep (when >= 3 months exist)
  if (allYearMonths.length >= 3) {
    const splitIdx = Math.floor(allYearMonths.length / 2);
    const earlierMonths = new Set(allYearMonths.slice(0, splitIdx));
    const recentMonths = new Set(allYearMonths.slice(splitIdx));

    for (const cat of state.categories) {
      if (cat.kind === 'income' || cat.kind === 'transfer') continue;
      const earlierSum = spendingTx
        .filter((t) => t.category === cat.name && earlierMonths.has(getTransactionMonth(t)))
        .reduce((s, t) => s + t.amount, 0);
      const recentSum = spendingTx
        .filter((t) => t.category === cat.name && recentMonths.has(getTransactionMonth(t)))
        .reduce((s, t) => s + t.amount, 0);
      const earlierAvg = earlierSum / Math.max(1, earlierMonths.size);
      const recentAvg = recentSum / Math.max(1, recentMonths.size);

      if (earlierAvg >= 40 && recentAvg > earlierAvg * 1.2) {
        const delta = round2(recentAvg - earlierAvg);
        insights.push({
          id: `det_creep_${cat.id}`,
          title: `${cat.name} spending rose ${Math.round(((recentAvg - earlierAvg) / earlierAvg) * 100)}% recently`,
          category: cat.name,
          opportunityType: 'category_creep',
          monthlyImpact: delta,
          annualImpact: round2(delta * 12),
          evidence: `Monthly average grew from ${earlierAvg.toFixed(2)} in earlier statements to ${recentAvg.toFixed(2)} in recent statements.`,
          recommendation: `Reverting ${cat.name} back toward your earlier baseline of ${earlierAvg.toFixed(0)}/mo reclaims ${delta.toFixed(0)}/mo.`,
          merchants: [],
          status: 'open',
          source: 'deterministic',
        });
      }
    }
  }

  // 3. Frequent small discretionary purchases (Restaurants & Cafes / Shopping)
  for (const targetCat of ['Restaurants & Cafes', 'Shopping & Retail']) {
    const catTx = spendingTx.filter((t) => t.category === targetCat);
    if (catTx.length >= 4 * monthCount) {
      const total = catTx.reduce((s, t) => s + t.amount, 0);
      const monthlyAvg = total / monthCount;
      const smallTx = catTx.filter((t) => t.amount <= 35);
      if (monthlyAvg >= 120 && smallTx.length >= 3 * monthCount) {
        const monthlyCut = round2(monthlyAvg * 0.25);
        const topFreq = Array.from(
          catTx.reduce((m, t) => {
            m.set(t.merchant, (m.get(t.merchant) ?? 0) + 1);
            return m;
          }, new Map<string, number>())
        )
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([name]) => name);

        insights.push({
          id: `det_freq_${targetCat.toLowerCase().replace(/[^a-z]/g, '_')}`,
          title: `High-frequency ${targetCat.toLowerCase()} purchases (${Math.round(catTx.length / monthCount)}x/mo)`,
          category: targetCat,
          opportunityType: 'frequent_discretionary',
          monthlyImpact: monthlyCut,
          annualImpact: round2(monthlyCut * 12),
          evidence: `${catTx.length} transactions totaling ${total.toFixed(2)} (${monthlyAvg.toFixed(2)}/mo), led by ${topFreq.join(', ')}.`,
          recommendation: `Setting a 25% cap reduction on impulse ${targetCat.toLowerCase()} stops saves ${(monthlyCut * 12).toFixed(0)} over 12 months.`,
          merchants: topFreq,
          status: 'open',
          source: 'deterministic',
        });
      }
    }
  }

  // 4. Bank & fee leakage
  const feeTx = spendingTx.filter(
    (t) =>
      t.category === 'Bank Fees' ||
      (t.category === 'Insurance & Bank Fees' &&
        /(fee|overdraft|atm|interest|late|service chg|monthly maint)/i.test(
          `${t.merchant} ${t.rawDescription}`
        ))
  );
  if (feeTx.length > 0) {
    const totalFees = feeTx.reduce((s, t) => s + t.amount, 0);
    const monthlyFee = round2(totalFees / monthCount);
    insights.push({
      id: 'det_bank_fees',
      title: `Avoidable bank, ATM, or interest fees detected`,
      category: 'Bank Fees',
      opportunityType: 'bill_optimization',
      monthlyImpact: monthlyFee,
      annualImpact: round2(monthlyFee * 12),
      evidence: `Found ${feeTx.length} fee-related charge(s) totaling ${totalFees.toFixed(2)} across your statements.`,
      recommendation:
        'Request fee waivers, enable low-balance alerts, or switch to a no-fee checking/ATM-reimbursing account.',
      merchants: Array.from(new Set(feeTx.map((t) => t.merchant))).slice(0, 4),
      status: 'open',
      source: 'deterministic',
    });
  }

  // 5. Budget target overruns
  for (const cat of state.categories) {
    if (cat.monthlyBudget !== null && cat.monthlyBudget > 0) {
      const catTotal = spendingTx
        .filter((t) => t.category === cat.name)
        .reduce((s, t) => s + t.amount, 0);
      const monthlyAvg = catTotal / monthCount;
      if (monthlyAvg > cat.monthlyBudget * 1.05) {
        const excess = round2(monthlyAvg - cat.monthlyBudget);
        insights.push({
          id: `det_budget_${cat.id}`,
          title: `${cat.name} averages ${excess.toFixed(0)}/mo above your target`,
          category: cat.name,
          opportunityType: 'category_creep',
          monthlyImpact: excess,
          annualImpact: round2(excess * 12),
          evidence: `Average monthly spend is ${monthlyAvg.toFixed(2)} compared to your ${cat.monthlyBudget.toFixed(2)} budget target.`,
          recommendation: `Bringing ${cat.name} back within your ${cat.monthlyBudget.toFixed(0)} monthly limit saves ${(excess * 12).toFixed(0)}/yr.`,
          merchants: [],
          status: 'open',
          source: 'deterministic',
        });
      }
    }
  }

  return insights.sort((a, b) => b.annualImpact - a.annualImpact);
}

export function buildAuditSummaryPayload(
  state: LedgerState,
  includeTransfers = false,
  selectedAccountId: string | 'all' = 'all'
) {
  const spendingTx = getSpendingTransactions(
    state.transactions,
    state.categories,
    includeTransfers,
    selectedAccountId
  );
  const monthsCovered = Array.from(
    new Set(spendingTx.map((t) => getTransactionMonth(t)))
  ).sort();

  const catMonthMap = new Map<string, { total: number; count: number }>();
  const merchantMap = new Map<
    string,
    {
      merchant: string;
      category: string;
      totalSpend: number;
      count: number;
      months: Set<string>;
    }
  >();

  for (const tx of spendingTx) {
    const txMonth = getTransactionMonth(tx);
    const cmKey = `${txMonth}::${tx.category}`;
    const cm = catMonthMap.get(cmKey) ?? { total: 0, count: 0 };
    cm.total += tx.amount;
    cm.count += 1;
    catMonthMap.set(cmKey, cm);

    const mKey = normalizeMerchantKey(tx.merchant) || tx.merchant.toLowerCase();
    const m = merchantMap.get(mKey) ?? {
      merchant: tx.merchant,
      category: tx.category,
      totalSpend: 0,
      count: 0,
      months: new Set<string>(),
    };
    m.totalSpend += tx.amount;
    m.count += 1;
    m.months.add(txMonth);
    merchantMap.set(mKey, m);
  }

  const monthlyCategoryTotals = Array.from(catMonthMap.entries()).map(
    ([key, val]) => {
      const [month, category] = key.split('::');
      return {
        month,
        category,
        total: round2(val.total),
        count: val.count,
      };
    }
  );

  const topMerchants = Array.from(merchantMap.values())
    .map((m) => ({
      merchant: m.merchant,
      category: m.category,
      totalSpend: round2(m.totalSpend),
      count: m.count,
      monthsCount: m.months.size,
    }))
    .sort((a, b) => b.totalSpend - a.totalSpend);

  const recurringCharges = detectRecurringMerchants(
    spendingTx,
    state.categories
  ).map((r) => ({
    merchant: r.merchant,
    category: r.category,
    averageAmount: r.averageAmount,
    monthsCount: r.monthsDetected.length,
  }));

  const selectedAcc =
    selectedAccountId === 'all'
      ? null
      : state.accounts.find((a) => a.id === selectedAccountId);

  return {
    currency: state.currency,
    accountScopeLabel: selectedAcc
      ? `${selectedAcc.name} (${selectedAcc.institution})`
      : `All ${state.accounts.length} Accounts Combined`,
    monthsCovered,
    monthlyCategoryTotals,
    topMerchants,
    recurringCharges,
  };
}

export function applyLearnedRulesToTransactions(
  transactions: Transaction[],
  rules: LedgerState['merchantRules']
): Transaction[] {
  if (rules.length === 0) return transactions;
  const orderedRules = [...rules].sort(
    (a, b) => (b.pattern?.length ?? 0) - (a.pattern?.length ?? 0)
  );
  return transactions.map((tx) => {
    if (tx.classificationSource === 'user_override') return tx;
    const rawHaystack = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
    const normHaystack = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
    for (const rule of orderedRules) {
      const pat = (rule.pattern || '').trim();
      if (!pat) continue;
      const normPat = normalizeMerchantKey(pat);
      if (
        rawHaystack.includes(pat.toLowerCase()) ||
        (normPat.length >= 2 && normHaystack.includes(normPat))
      ) {
        return {
          ...tx,
          category: rule.category,
          confidence: 1,
          classificationSource: 'learned_rule',
        };
      }
    }
    return tx;
  });
}
