import fs from 'fs';
import path from 'path';
import type {
  BankAccount,
  CategoryDefinition,
  LedgerState,
} from '../src/types/ledger.ts';
import { deduplicateCrossStatementTransactions } from './dedup.ts';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  LATEST_CATEGORIES_SEED_VERSION,
  recomputeStatementTotals,
} from '../src/utils/ledgerDefaults.ts';

export { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, recomputeStatementTotals };

const DATA_DIR = path.resolve(process.cwd(), 'data');
const LEDGER_FILE = path.resolve(DATA_DIR, 'ledger.json');

function createDefaultState(): LedgerState {
  return {
    currency: 'USD',
    categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
    accounts: DEFAULT_ACCOUNTS.map((a) => ({ ...a })),
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    statements: [],
    transactions: [],
    merchantRules: [],
    aiInsights: [],
    lastAiAuditAt: null,
  };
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

    // Keep the three known Santander accounts correctly identified on existing ledgers.
    const accountIdentityById: Record<string, Pick<BankAccount, 'name' | 'institution' | 'accountType' | 'lastFour'>> = {
      acc_checking: {
        name: 'Credit Card',
        institution: 'Santander',
        accountType: 'credit_card',
        lastFour: '8506',
      },
      acc_credit: {
        name: 'Everyday Current Account',
        institution: 'Santander',
        accountType: 'checking',
        lastFour: '9794',
      },
      acc_secondary: {
        name: 'Business Account',
        institution: 'Santander',
        accountType: 'checking',
        lastFour: '5915',
      },
    };
    for (const account of accounts) {
      const identity = accountIdentityById[account.id];
      if (
        identity &&
        (account.name !== identity.name ||
          account.institution !== identity.institution ||
          account.accountType !== identity.accountType ||
          account.lastFour !== identity.lastFour)
      ) {
        Object.assign(account, identity);
        migrated = true;
      }
    }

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

    if (seedVersion < 4) {
      const migrateLegacyDiningName = (name: string): string => {
        const lower = name.trim().toLowerCase();
        if (lower === 'dining & takeout' || lower === 'breakfast & cafes') {
          return 'Restaurants & Cafes';
        }
        return name;
      };

      const restaurantsDef = DEFAULT_CATEGORIES.find((c) => c.id === 'cat_dining')!;
      const breakfastCat = categories.find(
        (cat) => cat.id === 'cat_breakfast' || cat.name.trim().toLowerCase() === 'breakfast & cafes'
      );
      const breakfastBudget =
        breakfastCat && typeof breakfastCat.monthlyBudget === 'number'
          ? breakfastCat.monthlyBudget
          : null;

      // Remove Breakfast & Cafes and rename/deduplicate Dining & Takeout -> Restaurants & Cafes
      const nextCategories: CategoryDefinition[] = [];
      let hasRestaurantsAndCafes = false;

      for (const cat of categories) {
        const lower = cat.name.trim().toLowerCase();
        if (cat.id === 'cat_breakfast' || lower === 'breakfast & cafes') {
          continue;
        }
        if (cat.id === 'cat_dining' || lower === 'dining & takeout' || lower === 'restaurants & cafes') {
          if (!hasRestaurantsAndCafes) {
            const existingBudget =
              typeof cat.monthlyBudget === 'number' ? cat.monthlyBudget : null;
            const mergedBudget =
              existingBudget !== null && breakfastBudget !== null
                ? existingBudget + breakfastBudget
                : existingBudget ?? breakfastBudget;
            nextCategories.push({
              ...cat,
              name: 'Restaurants & Cafes',
              monthlyBudget: mergedBudget,
              description: restaurantsDef.description,
            });
            hasRestaurantsAndCafes = true;
          }
          continue;
        }
        nextCategories.push(cat);
      }

      if (!hasRestaurantsAndCafes) {
        nextCategories.splice(1, 0, {
          ...restaurantsDef,
          monthlyBudget: breakfastBudget,
        });
      }

      categories = nextCategories;
      transactions = transactions.map((t) => ({
        ...t,
        category: migrateLegacyDiningName(t.category),
      }));
      merchantRules = merchantRules.map((r) => ({
        ...r,
        category: migrateLegacyDiningName(r.category),
      }));
      if (Array.isArray(parsed.aiInsights)) {
        parsed.aiInsights = parsed.aiInsights.map((ins) => ({
          ...ins,
          category: migrateLegacyDiningName(ins.category),
        }));
      }
      migrated = true;
    }

    if (seedVersion < 5) {
      const splitCategoryTarget = (currentCategory: string, textHint: string): string => {
        const lower = currentCategory.trim().toLowerCase();
        const hint = textHint.toLowerCase();
        if (lower === 'subscriptions & software') {
          return /\b(apple\.com|google\s*play|google|adobe|microsoft|openai|chatgpt|icloud|dropbox|github|figma|notion|1password|bitwarden|software|app store|saas|vpn|antivirus)\b/i.test(
            hint
          )
            ? 'Software'
            : 'Subscriptions';
        }
        if (lower === 'insurance & bank fees') {
          return /\b(comisi[oó]n|mantenimiento|atm|overdraft|bank fee|interest|service chg|descubierto|cuota tarjeta)\b/i.test(
            hint
          )
            ? 'Bank Fees'
            : 'Insurance';
        }
        if (lower === 'transfers & debt payments') {
          return /\b(pago tarjeta|cuota tarjeta|liquidaci[oó]n(?: de)? tarjeta|credit card payment|card autopay|payment thank you|pr[eé]stamo|loan|debt|deuda|financiaci[oó]n|^pago\b)\b/i.test(
            hint
          )
            ? 'Debt Payments'
            : 'Transfers';
        }
        if (lower === 'ibi & taxes') {
          return /\b(ibi|bienes inmuebles)\b/i.test(hint) ? 'IBI' : 'Taxes';
        }
        return currentCategory;
      };

      const splitRenameMap: Record<string, string> = {
        'subscriptions & software': 'Subscriptions',
        'insurance & bank fees': 'Insurance',
        'transfers & debt payments': 'Transfers',
        'ibi & taxes': 'IBI',
      };

      const nextCategories: CategoryDefinition[] = [];
      const seenIds = new Set<string>();
      const seenNames = new Set<string>();

      for (const cat of categories) {
        const lower = cat.name.trim().toLowerCase();
        const renamed = splitRenameMap[lower];
        const nextName = renamed ?? cat.name;
        const nextLower = nextName.trim().toLowerCase();
        if (seenNames.has(nextLower)) continue;

        const matchingDef = DEFAULT_CATEGORIES.find(
          (d) => d.id === cat.id || d.name.toLowerCase() === nextLower
        );
        nextCategories.push({
          ...cat,
          name: nextName,
          description: matchingDef ? matchingDef.description : cat.description,
        });
        seenIds.add(cat.id);
        seenNames.add(nextLower);
      }

      // Ensure all 8 split default categories (plus any missing defaults) exist
      for (const defCat of DEFAULT_CATEGORIES) {
        if (!seenIds.has(defCat.id) && !seenNames.has(defCat.name.toLowerCase())) {
          nextCategories.push({ ...defCat });
          seenIds.add(defCat.id);
          seenNames.add(defCat.name.toLowerCase());
        }
      }

      categories = nextCategories;
      transactions = transactions.map((t) => ({
        ...t,
        category: splitCategoryTarget(t.category, `${t.merchant} ${t.rawDescription}`),
      }));
      merchantRules = merchantRules.map((r) => ({
        ...r,
        category: splitCategoryTarget(r.category, r.pattern),
      }));
      if (Array.isArray(parsed.aiInsights)) {
        parsed.aiInsights = parsed.aiInsights.map((ins) => ({
          ...ins,
          category: splitCategoryTarget(ins.category, `${ins.id} ${ins.title} ${ins.merchants?.join(' ') || ''}`),
        }));
      }
      migrated = true;
    }

    if (seedVersion < 6) {
      const gymCategory = DEFAULT_CATEGORIES.find((category) => category.id === 'cat_gym');
      if (
        gymCategory &&
        !categories.some(
          (category) =>
            category.id === gymCategory.id ||
            category.name.trim().toLowerCase() === gymCategory.name.toLowerCase()
        )
      ) {
        categories.push({ ...gymCategory });
      }
      migrated = true;
    }

    const result: LedgerState = {
      currency:
        typeof parsed.currency === 'string' && parsed.currency
          ? parsed.currency
          : 'USD',
      categoriesSeedVersion: 6,
      updatedAt:
        typeof parsed.updatedAt === 'string' && parsed.updatedAt
          ? parsed.updatedAt
          : undefined,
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
  const payload: LedgerState = {
    ...state,
    updatedAt:
      typeof state.updatedAt === 'string' && state.updatedAt
        ? state.updatedAt
        : new Date().toISOString(),
  };
  const tmpFile = path.resolve(DATA_DIR, `ledger.${process.pid}.tmp.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmpFile, LEDGER_FILE);
}
