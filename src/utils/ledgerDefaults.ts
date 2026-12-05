import type {
  BankAccount,
  CategoryDefinition,
  LedgerState,
} from '../types/ledger.ts';

export const LATEST_CATEGORIES_SEED_VERSION = 6;

export const DEFAULT_ACCOUNTS: BankAccount[] = [
  {
    id: 'acc_checking',
    name: 'Credit Card',
    institution: 'Santander',
    accountType: 'credit_card',
    lastFour: '8506',
    color: '#0F172A',
  },
  {
    id: 'acc_credit',
    name: 'Everyday Current Account',
    institution: 'Santander',
    accountType: 'checking',
    lastFour: '9794',
    color: '#0D9488',
  },
  {
    id: 'acc_secondary',
    name: 'Business Account',
    institution: 'Santander',
    accountType: 'checking',
    lastFour: '5915',
    color: '#2563EB',
  },
];

export const DEFAULT_CATEGORIES: CategoryDefinition[] = [
  {
    id: 'cat_groceries',
    name: 'Groceries',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0D9488',
    description:
      'Supermarkets (Mercadona, Carrefour, Lidl, Whole Foods), food markets, bakery, household essentials',
  },
  {
    id: 'cat_dining',
    name: 'Restaurants & Cafes',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#D97706',
    description:
      'Restaurants, cafes, coffee shops, bakeries, breakfast spots, bars, food delivery',
  },
  {
    id: 'cat_transport',
    name: 'Transport',
    monthlyBudget: null,
    kind: 'essential',
    color: '#2563EB',
    description:
      'Fuel, metro, bus, commuter train, taxi, Uber/Cabify, parking, tolls, auto maintenance',
  },
  {
    id: 'cat_telephone',
    name: 'Telephone & Internet',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0284C7',
    description:
      'Mobile phone plans, fiber internet, telecom carriers (Movistar, Vodafone, Orange, O2, AT&T)',
  },
  {
    id: 'cat_housing',
    name: 'Housing & Utilities',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0F172A',
    description:
      'Rent, mortgage, electricity, gas, water, community HOA fees, home maintenance',
  },
  {
    id: 'cat_ibi',
    name: 'IBI',
    monthlyBudget: null,
    kind: 'essential',
    color: '#334155',
    description:
      'IBI property tax (Impuesto sobre Bienes Inmuebles), SUMA property bills',
  },
  {
    id: 'cat_taxes',
    name: 'Taxes',
    monthlyBudget: null,
    kind: 'essential',
    color: '#1E293B',
    description:
      'Municipal council/waste fees, income tax, vehicle tax, Hacienda, Agencia Tributaria, IRS',
  },
  {
    id: 'cat_travel',
    name: 'Travel',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#7C3AED',
    description:
      'Flights, hotels, Airbnb, long-distance trains, car rentals, holiday trips',
  },
  {
    id: 'cat_subscriptions',
    name: 'Subscriptions',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#4F46E5',
    description:
      'Streaming services, gym memberships, digital news, music, recurring plans',
  },
  {
    id: 'cat_software',
    name: 'Software',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#6366F1',
    description:
      'Apps, cloud storage, AI tools, SaaS, software licenses, productivity suites',
  },
  {
    id: 'cat_shopping',
    name: 'Shopping & Retail',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#E11D48',
    description:
      'Home goods, electronics, online marketplaces, general merchandise',
  },
  {
    id: 'cat_clothes_shoes',
    name: 'Clothes & Shoes',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#BE185D',
    description:
      'Clothing stores, shoe shops, footwear, apparel, fashion accessories',
  },
  {
    id: 'cat_plants',
    name: 'Plants',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#15803D',
    description:
      'Plants, garden centers, nurseries, florists, flowers, pots, soil',
  },
  {
    id: 'cat_health',
    name: 'Healthcare & Pharmacy',
    monthlyBudget: null,
    kind: 'essential',
    color: '#059669',
    description: 'Doctors, pharmacies, dental, vision, medical supplies',
  },
  {
    id: 'cat_entertainment',
    name: 'Entertainment',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#9333EA',
    description: 'Cinema, concerts, museums, events, sports, leisure',
  },
  {
    id: 'cat_insurance',
    name: 'Insurance',
    monthlyBudget: null,
    kind: 'essential',
    color: '#64748B',
    description: 'Health, auto, home, life, and renters insurance policies',
  },
  {
    id: 'cat_bank_fees',
    name: 'Bank Fees',
    monthlyBudget: null,
    kind: 'essential',
    color: '#71717A',
    description:
      'Account maintenance fees, card fees, ATM fees, overdraft charges, wire fees, interest',
  },
  {
    id: 'cat_transfers',
    name: 'Transfers',
    monthlyBudget: null,
    kind: 'transfer',
    color: '#475569',
    description:
      'Inter-account transfers, Bizum, own-account moves, savings transfers',
  },
  {
    id: 'cat_debt_payments',
    name: 'Debt Payments',
    monthlyBudget: null,
    kind: 'transfer',
    color: '#57534E',
    description:
      'Credit card bill payments (pago tarjeta), loan repayments, financing payments',
  },
  {
    id: 'cat_income',
    name: 'Income & Deposits',
    monthlyBudget: null,
    kind: 'income',
    color: '#16A34A',
    description:
      'Payroll direct deposits, refunds, interest earned, reimbursements',
  },
  {
    id: 'cat_gym',
    name: 'Gym',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#0F766E',
    description: 'Gym memberships, fitness clubs, sports facilities, classes, personal training',
  },
  {
    id: 'cat_other',
    name: 'Other',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#94A3B8',
    description: 'Uncategorized or miscellaneous expenses',
  },
];

export function recomputeStatementTotals(state: LedgerState): boolean {
  const catKindMap = new Map(state.categories.map((c) => [c.name, c.kind]));
  let changed = false;

  for (const stmt of state.statements) {
    const stmtTx = state.transactions.filter((t) => t.statementId === stmt.id);
    const nextOutflow =
      Math.round(
        stmtTx
          .filter((t) => {
            if (t.type !== 'debit') return false;
            const kind = catKindMap.get(t.category);
            return kind !== 'income' && kind !== 'transfer';
          })
          .reduce((s, t) => s + t.amount, 0) * 100
      ) / 100;
    const nextInflow =
      Math.round(
        stmtTx
          .filter((t) => {
            if (t.type !== 'credit') return false;
            const kind = catKindMap.get(t.category);
            return kind !== 'transfer';
          })
          .reduce((s, t) => s + t.amount, 0) * 100
      ) / 100;

    if (stmt.totalOutflow !== nextOutflow || stmt.totalInflow !== nextInflow) {
      stmt.totalOutflow = nextOutflow;
      stmt.totalInflow = nextInflow;
      changed = true;
    }
  }
  return changed;
}

function cleanSpacesLocal(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function cleanMerchantName(rawDesc: string): string {
  let s = cleanSpacesLocal(rawDesc);

  const prefixes = [
    /^compra\s+internet\s+(?:no\s+euro\s+)?/i,
    /^compra\s+pa[ií]ses\s+ume\s+/i,
    /^compra\s+(?:no\s+euro|extranjero)\s+/i,
    /^pago\s+m[oó]vil\s+(?:en\s+)?/i,
    /^compra\s+(?:con\s+)?tarjeta\s+(?:en\s+|n[º°o]?\s*\d+\s+)?/i,
    /^compra\s+en\s+/i,
    /^pago\s+con\s+tarjeta\s+(?:en\s+)?/i,
    /^pago\s+en\s+/i,
    /^recibo\s+(?:domiciliado\s+)?(?:de\s+)?/i,
    /^domiciliaci[oó]n\s+(?:de\s+)?/i,
    /^adeudo\s+(?:sepa\s+)?(?:de\s+)?/i,
    /^transferencia\s+(?:sepa\s+)?(?:a\s+favor\s+de\s+|de\s+|a\s+)?/i,
    /^transf\.?\s+(?:a\s+|de\s+)?/i,
    /^bizum\s+(?:enviado\s+a\s+|recibido\s+de\s+|a\s+|de\s+)?/i,
    /^pos\s+deb(?:it)?\s+\d*\s*/i,
    /^card\s+purchase\s+(?:at\s+)?/i,
    /^debit\s+card\s+(?:purchase\s+)?/i,
    /^visa\s+(?:purchase\s+)?/i,
    /^mastercard\s+(?:purchase\s+)?/i,
  ];

  for (const rx of prefixes) {
    s = s.replace(rx, '');
  }

  s = s.replace(/\s+n[º°o.]?\s*recibo\b.*$/i, '');
  s = s.replace(/\s+ref\.?\s*mandato\b.*$/i, '');
  s = s.replace(/\s+value\s+date\s*:.*$/i, '');
  s = s.replace(/\s+fecha\s+valor\s*:.*$/i, '');
  s = s.replace(/\s+T\.?\s*CAMBIO\s*:.*$/i, '');
  s = s.replace(/\s+IMPORTE\s+EN\s+DIVISA\b.*$/i, '');
  s = s.replace(/\s*,\s*Concepto\s*:.*$/i, '');
  s = s.replace(/\s*,?\s*Tarj\.?\s*:?\s*[*•x\d]+.*$/i, '');
  s = s.replace(/\s+\*{2,}\d{4,}.*$/g, '');
  s = s.replace(/,\s*(?:S\.?A\.?|S\.?L\.?|S\.?A\.?U\.?|Barcelona|Madrid|Valencia|Sevilla|Spain|Espa[nñ]a|ES)\b.*$/i, '');
  s = s.replace(/,\s*[^,]+\s+ES\b.*$/i, '');
  s = s.replace(/\s+(?:S\.?A\.?|S\.?L\.?|S\.?A\.?U\.?)\s*$/i, '');
  s = s.replace(/\s+\d{6,}$/g, '');

  if (/^(?:www\.)?amazon(?:\.[a-z.]+)?\b/i.test(s)) {
    return 'Amazon';
  }
  if (/^google\s*\*\s*google\s+play\b/i.test(s)) {
    return 'Google Play';
  }
  if (/^(?:www\.)?[a-z0-9-]+\.[a-z]{2,}\*[a-z0-9]+$/i.test(s)) {
    s = s.replace(/^www\./i, '').replace(/\*[a-z0-9]+$/i, '');
  } else {
    s = s.replace(/\*[A-Z0-9]{5,}$/, '');
  }

  s = cleanSpacesLocal(s);

  if (!s) return cleanSpacesLocal(rawDesc).slice(0, 60) || 'Transaction';
  if (s === s.toUpperCase() && s.length > 3) {
    s = s.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return s.slice(0, 80);
}

