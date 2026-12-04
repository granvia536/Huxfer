import fs from 'fs';
import path from 'path';
import type {
  BankAccount,
  CategoryDefinition,
  LedgerState,
} from '../src/types/ledger.ts';
import { deduplicateCrossStatementTransactions } from './dedup.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const LEDGER_FILE = path.resolve(DATA_DIR, 'ledger.json');

export const DEFAULT_ACCOUNTS: BankAccount[] = [
  {
    id: 'acc_checking',
    name: 'Current Account 1',
    institution: 'Bank Account 1',
    accountType: 'checking',
    lastFour: '',
    color: '#0F172A',
  },
  {
    id: 'acc_secondary',
    name: 'Current Account 2',
    institution: 'Bank Account 2',
    accountType: 'checking',
    lastFour: '',
    color: '#2563EB',
  },
  {
    id: 'acc_credit',
    name: 'Credit Card',
    institution: 'Bank Account 3',
    accountType: 'credit_card',
    lastFour: '',
    color: '#0D9488',
  },
];

export const DEFAULT_CATEGORIES: CategoryDefinition[] = [
  {
    id: 'cat_groceries',
    name: 'Groceries',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0D9488',
    description: 'Supermarkets (Mercadona, Carrefour, Lidl, Whole Foods), food markets, bakery, household essentials',
  },
  {
    id: 'cat_breakfast',
    name: 'Breakfast & Cafes',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#B45309',
    description: 'Morning coffee, cafes, bakeries, pastries, breakfast spots',
  },
  {
    id: 'cat_dining',
    name: 'Dining & Takeout',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#D97706',
    description: 'Restaurants, lunch/dinner, bars, food delivery',
  },
  {
    id: 'cat_transport',
    name: 'Transport',
    monthlyBudget: null,
    kind: 'essential',
    color: '#2563EB',
    description: 'Fuel, metro, bus, commuter train, taxi, Uber/Cabify, parking, tolls, auto maintenance',
  },
  {
    id: 'cat_telephone',
    name: 'Telephone & Internet',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0284C7',
    description: 'Mobile phone plans, fiber internet, telecom carriers (Movistar, Vodafone, Orange, O2, AT&T)',
  },
  {
    id: 'cat_housing',
    name: 'Housing & Utilities',
    monthlyBudget: null,
    kind: 'essential',
    color: '#0F172A',
    description: 'Rent, mortgage, electricity, gas, water, community HOA fees, home maintenance',
  },
  {
    id: 'cat_ibi',
    name: 'IBI & Taxes',
    monthlyBudget: null,
    kind: 'essential',
    color: '#334155',
    description: 'IBI property tax, municipal taxes, council/waste fees, income or vehicle tax',
  },
  {
    id: 'cat_travel',
    name: 'Travel',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#7C3AED',
    description: 'Flights, hotels, Airbnb, long-distance trains, car rentals, holiday trips',
  },
  {
    id: 'cat_subscriptions',
    name: 'Subscriptions & Software',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#4F46E5',
    description: 'Streaming services, cloud storage, apps, gym memberships, digital news',
  },
  {
    id: 'cat_shopping',
    name: 'Shopping & Retail',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#E11D48',
    description: 'Home goods, electronics, online marketplaces, general merchandise',
  },
  {
    id: 'cat_clothes_shoes',
    name: 'Clothes & Shoes',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#BE185D',
    description: 'Clothing stores, shoe shops, footwear, apparel, fashion accessories',
  },
  {
    id: 'cat_plants',
    name: 'Plants',
    monthlyBudget: null,
    kind: 'discretionary',
    color: '#15803D',
    description: 'Plants, garden centers, nurseries, florists, flowers, pots, soil',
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
    name: 'Insurance & Bank Fees',
    monthlyBudget: null,
    kind: 'essential',
    color: '#64748B',
    description: 'Health/auto/home insurance, overdraft fees, card/account fees, interest charges',
  },
  {
    id: 'cat_transfers',
    name: 'Transfers & Debt Payments',
    monthlyBudget: null,
    kind: 'transfer',
    color: '#475569',
    description: 'Credit card payments, inter-account transfers, loan repayments, savings transfers',
  },
  {
    id: 'cat_income',
    name: 'Income & Deposits',
    monthlyBudget: null,
    kind: 'income',
    color: '#16A34A',
    description: 'Payroll direct deposits, refunds, interest earned, reimbursements',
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

function createDefaultState(): LedgerState {
  return {
    currency: 'USD',
    categoriesSeedVersion: 3,
    accounts: DEFAULT_ACCOUNTS.map((a) => ({ ...a })),
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    statements: [],
    transactions: [],
    merchantRules: [],
    aiInsights: [],
    lastAiAuditAt: null,
  };
}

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

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function readLedgerState(): LedgerState {
  ensureDataDir();
  if (!fs.existsSync(LEDGER_FILE)) {
    const initial = createDefaultState();
    writeLedgerState(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(LEDGER_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<LedgerState>;
    const rawAccounts =
      Array.isArray(parsed.accounts) && parsed.accounts.length > 0
        ? parsed.accounts
        : DEFAULT_ACCOUNTS.map((a) => ({ ...a }));
    const accounts = rawAccounts.map((acc) => {
      if (acc.id === 'acc_checking' && acc.name === 'Primary Checking') {
        return { ...acc, name: 'Current Account 1', accountType: 'checking' as const };
      }
      if (
        acc.id === 'acc_secondary' &&
        acc.name === 'Joint / Secondary Account' &&
        acc.accountType === 'savings'
      ) {
        return { ...acc, name: 'Current Account 2', accountType: 'checking' as const };
      }
      return acc;
    });
    const seedVersion = typeof parsed.categoriesSeedVersion === 'number' ? parsed.categoriesSeedVersion : 1;
    let migrated = false;

    const defaultAccId = accounts[0].id;
    const statements = Array.isArray(parsed.statements)
      ? parsed.statements.map((s) => ({
          ...s,
          accountId: s.accountId || defaultAccId,
        }))
      : [];
    let transactions = Array.isArray(parsed.transactions)
      ? parsed.transactions.map((t) => {
          const dateMonth =
            typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date)
              ? t.date.slice(0, 7)
              : null;
          const nextMonth = dateMonth ?? t.statementMonth;
          if (dateMonth && t.statementMonth !== dateMonth) {
            migrated = true;
          }
          return {
            ...t,
            accountId: t.accountId || defaultAccId,
            statementMonth: nextMonth,
          };
        })
      : [];

    let categories =
      Array.isArray(parsed.categories) && parsed.categories.length > 0
        ? parsed.categories.map((c) => ({ ...c }))
        : DEFAULT_CATEGORIES.map((c) => ({ ...c }));

    let merchantRules = Array.isArray(parsed.merchantRules)
      ? parsed.merchantRules.map((r) => ({ ...r }))
      : [];

    if (seedVersion < 2) {
      // Rename legacy broad labels cleanly while keeping transactions linked
      const renameMap: Record<string, string> = {
        'Transportation & Fuel': 'Transport',
        'Entertainment & Travel': 'Travel',
      };
      categories = categories.map((c) => {
        const nextName = renameMap[c.name];
        if (nextName && !categories.some((other) => other.name === nextName)) {
          return { ...c, name: nextName };
        }
        return c;
      });
      transactions = transactions.map((t) => ({
        ...t,
        category: renameMap[t.category] || t.category,
      }));
      merchantRules = merchantRules.map((r) => ({
        ...r,
        category: renameMap[r.category] || r.category,
      }));

      // Add missing granular categories without duplicating
      for (const defCat of DEFAULT_CATEGORIES) {
        if (
          !categories.some(
            (c) => c.id === defCat.id || c.name.toLowerCase() === defCat.name.toLowerCase()
          )
        ) {
          categories.push({ ...defCat });
        }
      }
      migrated = true;
    }

    if (seedVersion < 3) {
      for (const defCat of DEFAULT_CATEGORIES) {
        if (
          !categories.some(
            (c) => c.id === defCat.id || c.name.toLowerCase() === defCat.name.toLowerCase()
          )
        ) {
          categories.push({ ...defCat });
        }
      }
      migrated = true;
    }

    const result: LedgerState = {
      currency:
        typeof parsed.currency === 'string' && parsed.currency
          ? parsed.currency
          : 'USD',
      categoriesSeedVersion: 3,
      accounts,
      categories,
      statements,
      transactions,
      merchantRules,
      aiInsights: Array.isArray(parsed.aiInsights) ? parsed.aiInsights : [],
      lastAiAuditAt:
        typeof parsed.lastAiAuditAt === 'string' ? parsed.lastAiAuditAt : null,
    };

    const deduped = deduplicateCrossStatementTransactions(
      result.transactions,
      result.statements
    );
    if (deduped.removedCount > 0) {
      result.transactions = deduped.transactions;
      result.statements = deduped.statements;
      migrated = true;
    }

    if (recomputeStatementTotals(result)) {
      migrated = true;
    }

    if (migrated) {
      writeLedgerState(result);
    }

    return result;
  } catch {
    const fallback = createDefaultState();
    writeLedgerState(fallback);
    return fallback;
  }
}

export function writeLedgerState(state: LedgerState): void {
  ensureDataDir();
  const tmpFile = path.resolve(DATA_DIR, `ledger.${process.pid}.tmp.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpFile, LEDGER_FILE);
}
