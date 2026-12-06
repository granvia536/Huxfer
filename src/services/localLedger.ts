import type {
  BankAccount,
  BankStatement,
  CategoryDefinition,
  LedgerState,
  MerchantRule,
  SavingsInsight,
  Transaction,
} from '../types/ledger.ts';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  LATEST_CATEGORIES_SEED_VERSION,
  recomputeStatementTotals,
} from '../utils/ledgerDefaults.ts';

const DB_NAME = 'huxfer-local-db';
const DB_VERSION = 1;
const STORE_NAME = 'ledger';
const LEDGER_KEY = 'primary';
const LS_FALLBACK_KEY = 'huxfer_ledger_state_v1';
const LS_BACKUP_PREFS_KEY = 'huxfer_backup_prefs_v1';

export interface BackupPreferences {
  autoMonthlyEnabled: boolean;
  lastBackupAt: string | null;
  lastAutoBackupMonth: string | null;
}

export interface HuxferBackupEnvelope {
  format: 'huxfer-backup';
  version: 1;
  exportedAt: string;
  appName: 'Huxfer';
  ledger: LedgerState;
}

export function getCurrentYearMonth(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getCurrentDateStamp(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function createEmptyLedgerState(currency = 'EUR'): LedgerState {
  return {
    currency,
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

export function normalizeLedgerState(raw: Partial<LedgerState> | null | undefined): LedgerState {
  const accounts: BankAccount[] =
    Array.isArray(raw?.accounts) && raw.accounts.length > 0
      ? raw.accounts.map((a) => ({
          id: String(a.id || `acc_${crypto.randomUUID()}`),
          name: String(a.name || 'Account'),
          institution: String(a.institution || 'Bank Institution'),
          accountType: ['checking', 'credit_card', 'savings', 'other'].includes(a.accountType)
            ? a.accountType
            : 'checking',
          lastFour: String(a.lastFour || '').replace(/\D/g, '').slice(-4),
          color: String(a.color || '#334155'),
        }))
      : DEFAULT_ACCOUNTS.map((a) => ({ ...a }));

  const categories: CategoryDefinition[] =
    Array.isArray(raw?.categories) && raw.categories.length > 0
      ? raw.categories.map((c) => ({
          id: String(c.id || `cat_${crypto.randomUUID()}`),
          name: String(c.name || 'Other'),
          monthlyBudget:
            typeof c.monthlyBudget === 'number' && Number.isFinite(c.monthlyBudget) && c.monthlyBudget >= 0
              ? Math.round(c.monthlyBudget * 100) / 100
              : null,
          kind: ['essential', 'discretionary', 'income', 'transfer'].includes(c.kind)
            ? c.kind
            : 'discretionary',
          color: String(c.color || '#334155'),
          description: String(c.description || ''),
        }))
      : DEFAULT_CATEGORIES.map((c) => ({ ...c }));

  // Ensure any newer default categories exist without overwriting user edits/budgets
  const existingCatIds = new Set(categories.map((c) => c.id));
  const existingCatNames = new Set(categories.map((c) => c.name.trim().toLowerCase()));
  for (const defCat of DEFAULT_CATEGORIES) {
    if (!existingCatIds.has(defCat.id) && !existingCatNames.has(defCat.name.toLowerCase())) {
      categories.push({ ...defCat });
      existingCatIds.add(defCat.id);
      existingCatNames.add(defCat.name.toLowerCase());
    }
  }

  const defaultAccountId = accounts[0]?.id || 'acc_checking';

  const statements: BankStatement[] = Array.isArray(raw?.statements)
    ? raw.statements.map((s) => ({
        id: String(s.id || `stmt_${crypto.randomUUID()}`),
        accountId: String(s.accountId || defaultAccountId),
        filename: String(s.filename || 'statement.pdf'),
        bankName: String(s.bankName || 'Bank'),
        accountLabel: String(s.accountLabel || 'Account'),
        statementMonth: String(s.statementMonth || getCurrentYearMonth()),
        periodStart: String(s.periodStart || ''),
        periodEnd: String(s.periodEnd || ''),
        currency: String(s.currency || raw?.currency || 'EUR'),
        totalOutflow: Number(s.totalOutflow) || 0,
        totalInflow: Number(s.totalInflow) || 0,
        transactionCount: Number(s.transactionCount) || 0,
        uploadedAt: String(s.uploadedAt || new Date().toISOString()),
      }))
    : [];

  const transactions: Transaction[] = Array.isArray(raw?.transactions)
    ? raw.transactions.map((t) => ({
        id: String(t.id || `tx_${crypto.randomUUID()}`),
        statementId: String(t.statementId || ''),
        accountId: String(t.accountId || defaultAccountId),
        statementMonth: String(t.statementMonth || getCurrentYearMonth()),
        date: String(t.date || ''),
        merchant: String(t.merchant || 'Unknown'),
        rawDescription: String(t.rawDescription || ''),
        amount: Math.max(0, Number(t.amount) || 0),
        type: t.type === 'credit' ? 'credit' : 'debit',
        category: String(t.category || 'Other'),
        confidence:
          typeof t.confidence === 'number' && Number.isFinite(t.confidence)
            ? Math.min(1, Math.max(0, t.confidence))
            : 0.85,
        classificationSource: ['ml_model', 'learned_rule', 'user_override'].includes(
          t.classificationSource
        )
          ? t.classificationSource
          : 'ml_model',
        notes: typeof t.notes === 'string' && t.notes ? t.notes : undefined,
        splitGroupId:
          typeof t.splitGroupId === 'string' && t.splitGroupId
            ? t.splitGroupId
            : undefined,
        splitTotalAmount:
          typeof t.splitTotalAmount === 'number' &&
          Number.isFinite(t.splitTotalAmount) &&
          t.splitTotalAmount > 0
            ? Math.round(t.splitTotalAmount * 100) / 100
            : undefined,
      }))
    : [];

  const merchantRules: MerchantRule[] = Array.isArray(raw?.merchantRules)
    ? raw.merchantRules.map((r) => ({
        id: String(r.id || `rule_${crypto.randomUUID()}`),
        pattern: String(r.pattern || ''),
        category: String(r.category || 'Other'),
        updatedAt: String(r.updatedAt || new Date().toISOString()),
        hitCount: Math.max(1, Number(r.hitCount) || 1),
      }))
    : [];

  const aiInsights: SavingsInsight[] = Array.isArray(raw?.aiInsights)
    ? raw.aiInsights.map((i) => ({
        id: String(i.id || `ai_${crypto.randomUUID()}`),
        title: String(i.title || ''),
        category: String(i.category || 'Other'),
        opportunityType: [
          'recurring_subscription',
          'category_creep',
          'frequent_discretionary',
          'bill_optimization',
          'duplicate_charge',
        ].includes(i.opportunityType)
          ? i.opportunityType
          : 'bill_optimization',
        monthlyImpact: Number(i.monthlyImpact) || 0,
        annualImpact: Number(i.annualImpact) || 0,
        evidence: String(i.evidence || ''),
        recommendation: String(i.recommendation || ''),
        merchants: Array.isArray(i.merchants) ? i.merchants.map(String) : [],
        status: ['open', 'saved', 'dismissed'].includes(i.status) ? i.status : 'open',
        source: i.source === 'deterministic' ? 'deterministic' : 'ai_audit',
      }))
    : [];

  statements.sort((a, b) => b.statementMonth.localeCompare(a.statementMonth));
  transactions.sort((a, b) => b.date.localeCompare(a.date));
  merchantRules.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const state: LedgerState = {
    currency: typeof raw?.currency === 'string' && raw.currency ? raw.currency : 'EUR',
    categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
    accounts,
    categories,
    statements,
    transactions,
    merchantRules,
    aiInsights,
    lastAiAuditAt: typeof raw?.lastAiAuditAt === 'string' ? raw.lastAiAuditAt : null,
  };

  recomputeStatementTotals(state);
  return state;
}

function openLedgerDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readFromIdb(): Promise<LedgerState | null> {
  const db = await openLedgerDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(LEDGER_KEY);
      req.onsuccess = () => {
        db.close();
        if (req.result && typeof req.result === 'object') {
          resolve(normalizeLedgerState(req.result as Partial<LedgerState>));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeToIdb(state: LedgerState): Promise<boolean> {
  const db = await openLedgerDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(state, LEDGER_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function saveLocalLedgerState(state: LedgerState): Promise<void> {
  const wroteIdb = await writeToIdb(state);
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(state));
  } catch {
    if (!wroteIdb) {
      throw new Error('Device storage is full or unavailable.');
    }
  }
}

export async function loadLocalLedgerState(
  serverSeed?: LedgerState | null
): Promise<LedgerState> {
  const idbState = await readFromIdb();
  if (idbState) {
    // If device had only empty defaults while server already has statements/rules, merge server once
    const idbHasData = hasUserLedgerData(idbState);
    const serverHasData = Boolean(serverSeed && hasUserLedgerData(serverSeed));
    if (!idbHasData && serverHasData && serverSeed) {
      const merged = normalizeLedgerState(serverSeed);
      await saveLocalLedgerState(merged);
      return merged;
    }
    return idbState;
  }

  try {
    const rawLs = localStorage.getItem(LS_FALLBACK_KEY);
    if (rawLs) {
      const parsed = normalizeLedgerState(JSON.parse(rawLs) as Partial<LedgerState>);
      await saveLocalLedgerState(parsed);
      return parsed;
    }
  } catch {
    // Ignore corrupt localStorage fallback
  }

  const initial = serverSeed
    ? normalizeLedgerState(serverSeed)
    : createEmptyLedgerState('EUR');
  await saveLocalLedgerState(initial);
  return initial;
}

export function hasUserLedgerData(state: LedgerState): boolean {
  return (
    state.statements.length > 0 ||
    state.transactions.length > 0 ||
    state.merchantRules.length > 0 ||
    state.categories.some((c) => c.monthlyBudget !== null) ||
    state.categories.length > DEFAULT_CATEGORIES.length
  );
}

export function getBackupPreferences(): BackupPreferences {
  try {
    const raw = localStorage.getItem(LS_BACKUP_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BackupPreferences>;
      return {
        autoMonthlyEnabled: parsed.autoMonthlyEnabled !== false,
        lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null,
        lastAutoBackupMonth:
          typeof parsed.lastAutoBackupMonth === 'string' ? parsed.lastAutoBackupMonth : null,
      };
    }
  } catch {
    // Use defaults
  }
  return {
    autoMonthlyEnabled: true,
    lastBackupAt: null,
    lastAutoBackupMonth: null,
  };
}

export function saveBackupPreferences(prefs: BackupPreferences): BackupPreferences {
  try {
    localStorage.setItem(LS_BACKUP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
  return prefs;
}

export function buildBackupEnvelope(state: LedgerState): HuxferBackupEnvelope {
  return {
    format: 'huxfer-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    appName: 'Huxfer',
    ledger: state,
  };
}

export function downloadBackupFile(
  state: LedgerState,
  customFilename?: string
): { filename: string; prefs: BackupPreferences } {
  const filename = customFilename || `huxfer-backup-${getCurrentDateStamp()}.json`;
  const json = JSON.stringify(buildBackupEnvelope(state), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, 1500);

  const currentPrefs = getBackupPreferences();
  const nextPrefs = saveBackupPreferences({
    ...currentPrefs,
    lastBackupAt: new Date().toISOString(),
    lastAutoBackupMonth: getCurrentYearMonth(),
  });
  return { filename, prefs: nextPrefs };
}

export function parseBackupFileText(rawText: string): LedgerState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, '').trim());
  } catch {
    throw new Error('This file is not a valid JSON backup.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup file is empty or unreadable.');
  }

  const record = parsed as Record<string, unknown>;
  let candidate: Partial<LedgerState>;

  if (record.format === 'huxfer-backup' && record.ledger && typeof record.ledger === 'object') {
    candidate = record.ledger as Partial<LedgerState>;
  } else if (
    Array.isArray(record.accounts) &&
    Array.isArray(record.categories) &&
    Array.isArray(record.transactions)
  ) {
    candidate = record as Partial<LedgerState>;
  } else {
    throw new Error(
      'This file does not look like a Huxfer backup. Please select a huxfer-backup-*.json file.'
    );
  }

  return normalizeLedgerState(candidate);
}
