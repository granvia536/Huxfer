import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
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

const VALID_ID_RX = /^[a-zA-Z0-9_-]{1,128}$/;

function ensureValidDocId(rawId: string | undefined, prefix: string): string {
  const cleaned = typeof rawId === 'string' ? rawId.trim() : '';
  if (VALID_ID_RX.test(cleaned)) return cleaned;
  const normalized = cleaned.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  if (normalized.length >= 1 && VALID_ID_RX.test(normalized)) return normalized;
  return `${prefix}_${crypto.randomUUID()}`;
}

function clipText(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : '';
  const result = s || fallback;
  return result.slice(0, maxLen);
}

function sanitizeNumber(val: unknown, fallback = 0, min = 0): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  return Math.max(min, Math.round(n * 100) / 100);
}

type BatchOp =
  | { kind: 'set'; path: string; id: string; data: Record<string, unknown> }
  | { kind: 'update'; path: string; id: string; data: Record<string, unknown> }
  | { kind: 'delete'; path: string; id: string };

async function commitChunkedOps(ops: BatchOp[]): Promise<void> {
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      const ref = doc(db, op.path, op.id);
      if (op.kind === 'set') {
        batch.set(ref, op.data);
      } else if (op.kind === 'update') {
        batch.update(ref, op.data);
      } else {
        batch.delete(ref);
      }
    }
    try {
      await batch.commit();
    } catch (error) {
      const firstOp = chunk[0];
      const opType =
        firstOp?.kind === 'delete'
          ? OperationType.DELETE
          : firstOp?.kind === 'update'
            ? OperationType.UPDATE
            : OperationType.WRITE;
      handleFirestoreError(error, opType, firstOp?.path ?? 'users');
    }
  }
}

function buildAccountPayload(uid: string, acc: BankAccount, isCreate: boolean): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ownerId: uid,
    name: clipText(acc.name, 60, 'Account'),
    institution: clipText(acc.institution, 80, 'Bank Institution'),
    accountType: ['checking', 'credit_card', 'savings', 'other'].includes(acc.accountType)
      ? acc.accountType
      : 'checking',
    lastFour: clipText(acc.lastFour, 4, '').replace(/\D/g, '').slice(-4),
    color: /^#[0-9A-Fa-f]{3,15}$/.test(acc.color || '') ? acc.color : '#334155',
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function buildCategoryPayload(
  uid: string,
  cat: CategoryDefinition,
  isCreate: boolean
): Record<string, unknown> {
  const safeBudget =
    typeof cat.monthlyBudget === 'number' && Number.isFinite(cat.monthlyBudget) && cat.monthlyBudget >= 0
      ? Math.min(100000000, Math.round(cat.monthlyBudget * 100) / 100)
      : null;
  const base: Record<string, unknown> = {
    ownerId: uid,
    name: clipText(cat.name, 60, 'Other'),
    monthlyBudget: safeBudget,
    kind: ['essential', 'discretionary', 'income', 'transfer'].includes(cat.kind)
      ? cat.kind
      : 'discretionary',
    color: /^#[0-9A-Fa-f]{3,15}$/.test(cat.color || '') ? cat.color : '#334155',
    description: clipText(cat.description, 240, ''),
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function buildStatementPayload(
  uid: string,
  stmt: BankStatement,
  isCreate: boolean
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ownerId: uid,
    accountId: ensureValidDocId(stmt.accountId, 'acc'),
    filename: clipText(stmt.filename, 160, 'statement.pdf'),
    bankName: clipText(stmt.bankName, 100, 'Bank'),
    accountLabel: clipText(stmt.accountLabel, 100, 'Account'),
    statementMonth: clipText(stmt.statementMonth, 20, new Date().toISOString().slice(0, 7)),
    periodStart: clipText(stmt.periodStart, 20, ''),
    periodEnd: clipText(stmt.periodEnd, 20, ''),
    currency: clipText(stmt.currency, 10, 'EUR'),
    totalOutflow: sanitizeNumber(stmt.totalOutflow, 0, 0),
    totalInflow: sanitizeNumber(stmt.totalInflow, 0, 0),
    transactionCount: Math.max(0, Math.floor(Number(stmt.transactionCount) || 0)),
    uploadedAt: clipText(stmt.uploadedAt, 40, new Date().toISOString()),
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function buildTransactionPayload(
  uid: string,
  tx: Transaction,
  isCreate: boolean
): Record<string, unknown> {
  const conf =
    typeof tx.confidence === 'number' && Number.isFinite(tx.confidence)
      ? Math.min(1, Math.max(0, tx.confidence))
      : 0.85;
  const base: Record<string, unknown> = {
    ownerId: uid,
    statementId: ensureValidDocId(tx.statementId, 'stmt'),
    accountId: ensureValidDocId(tx.accountId, 'acc'),
    statementMonth: clipText(tx.statementMonth, 20, '2026-01'),
    date: clipText(tx.date, 20, '2026-01-01'),
    merchant: clipText(tx.merchant, 160, 'Unknown Merchant'),
    rawDescription: clipText(tx.rawDescription, 500, ''),
    amount: sanitizeNumber(tx.amount, 0, 0),
    type: tx.type === 'credit' ? 'credit' : 'debit',
    category: clipText(tx.category, 80, 'Other'),
    confidence: conf,
    classificationSource: ['ml_model', 'learned_rule', 'user_override'].includes(
      tx.classificationSource
    )
      ? tx.classificationSource
      : 'ml_model',
    notes: clipText(tx.notes, 300, ''),
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function buildRulePayload(
  uid: string,
  rule: MerchantRule,
  isCreate: boolean
): Record<string, unknown> {
  const pat = clipText(rule.pattern, 100, 'company');
  const base: Record<string, unknown> = {
    ownerId: uid,
    pattern: pat.length >= 2 ? pat : `${pat}_`.slice(0, 2),
    category: clipText(rule.category, 80, 'Other'),
    hitCount: Math.max(0, Math.floor(Number(rule.hitCount) || 1)),
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function buildInsightPayload(
  uid: string,
  ins: SavingsInsight,
  isCreate: boolean
): Record<string, unknown> {
  const merchants = Array.isArray(ins.merchants)
    ? ins.merchants
        .filter((m) => typeof m === 'string' && m.trim().length > 0)
        .slice(0, 10)
        .map((m) => clipText(m, 160, 'Merchant'))
    : [];
  const base: Record<string, unknown> = {
    ownerId: uid,
    title: clipText(ins.title, 180, 'Savings Opportunity'),
    category: clipText(ins.category, 80, 'Other'),
    opportunityType: [
      'recurring_subscription',
      'category_creep',
      'frequent_discretionary',
      'bill_optimization',
      'duplicate_charge',
    ].includes(ins.opportunityType)
      ? ins.opportunityType
      : 'bill_optimization',
    monthlyImpact: typeof ins.monthlyImpact === 'number' && Number.isFinite(ins.monthlyImpact) ? Math.round(ins.monthlyImpact * 100) / 100 : 0,
    annualImpact: typeof ins.annualImpact === 'number' && Number.isFinite(ins.annualImpact) ? Math.round(ins.annualImpact * 100) / 100 : 0,
    evidence: clipText(ins.evidence, 600, ''),
    recommendation: clipText(ins.recommendation, 600, ''),
    merchants,
    status: ['open', 'saved', 'dismissed'].includes(ins.status) ? ins.status : 'open',
    source: ins.source === 'deterministic' ? 'deterministic' : 'ai_audit',
    updatedAt: serverTimestamp(),
  };
  if (isCreate) base.createdAt = serverTimestamp();
  return base;
}

function timestampToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

async function fetchOwnedSubcollection<T>(
  uid: string,
  subcollection: string,
  maxItems: number,
  mapper: (id: string, data: Record<string, unknown>) => T
): Promise<T[]> {
  const path = `users/${uid}/${subcollection}`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapper(d.id, d.data() as Record<string, unknown>));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadOrSeedUserLedger(
  uid: string,
  localFallbackState?: LedgerState | null
): Promise<{ state: LedgerState; importedLocalCount: number }> {
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let userSnap;
  try {
    userSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const localHasData = Boolean(
    localFallbackState &&
      (localFallbackState.statements.length > 0 ||
        localFallbackState.merchantRules.length > 0)
  );

  // Case 1: First time this Google account connects to Firebase
  if (!userSnap.exists()) {
    const seedSource: LedgerState = localHasData && localFallbackState
      ? localFallbackState
      : {
          currency: localFallbackState?.currency || 'EUR',
          categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
          accounts:
            localFallbackState?.accounts?.length
              ? localFallbackState.accounts.map((a) => ({ ...a }))
              : DEFAULT_ACCOUNTS.map((a) => ({ ...a })),
          categories:
            localFallbackState?.categories?.length
              ? localFallbackState.categories.map((c) => ({ ...c }))
              : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
          statements: [],
          transactions: [],
          merchantRules: [],
          aiInsights: [],
          lastAiAuditAt: null,
        };

    // Create parent root document FIRST so Master Gate rules pass for subcollections
    try {
      await setDoc(userRef, {
        ownerId: uid,
        currency: clipText(seedSource.currency, 10, 'EUR'),
        categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
        lastAiAuditAt: seedSource.lastAiAuditAt
          ? clipText(seedSource.lastAiAuditAt, 40)
          : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }

    const ops: BatchOp[] = [];
    for (const acc of seedSource.accounts) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/accounts`,
        id: ensureValidDocId(acc.id, 'acc'),
        data: buildAccountPayload(uid, acc, true),
      });
    }
    for (const cat of seedSource.categories) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/categories`,
        id: ensureValidDocId(cat.id, 'cat'),
        data: buildCategoryPayload(uid, cat, true),
      });
    }
    for (const stmt of seedSource.statements) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/statements`,
        id: ensureValidDocId(stmt.id, 'stmt'),
        data: buildStatementPayload(uid, stmt, true),
      });
    }
    for (const tx of seedSource.transactions) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/transactions`,
        id: ensureValidDocId(tx.id, 'tx'),
        data: buildTransactionPayload(uid, tx, true),
      });
    }
    for (const rule of seedSource.merchantRules) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/merchantRules`,
        id: ensureValidDocId(rule.id, 'rule'),
        data: buildRulePayload(uid, rule, true),
      });
    }
    for (const ins of seedSource.aiInsights) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/aiInsights`,
        id: ensureValidDocId(ins.id, 'ai'),
        data: buildInsightPayload(uid, ins, true),
      });
    }

    await commitChunkedOps(ops);

    return {
      state: {
        currency: clipText(seedSource.currency, 10, 'EUR'),
        categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
        accounts: seedSource.accounts.map((a) => ({ ...a })),
        categories: seedSource.categories.map((c) => ({ ...c })),
        statements: seedSource.statements.map((s) => ({ ...s })),
        transactions: seedSource.transactions.map((t) => ({ ...t })),
        merchantRules: seedSource.merchantRules.map((r) => ({ ...r })),
        aiInsights: seedSource.aiInsights.map((i) => ({ ...i })),
        lastAiAuditAt: seedSource.lastAiAuditAt ?? null,
      },
      importedLocalCount: localHasData ? seedSource.transactions.length : 0,
    };
  }

  // Case 2: Load existing Firebase ledger
  const meta = userSnap.data() as Record<string, unknown>;
  const [accounts, categories, statements, transactions, merchantRules, aiInsights] =
    await Promise.all([
      fetchOwnedSubcollection<BankAccount>(uid, 'accounts', 100, (id, d) => ({
        id,
        name: String(d.name || 'Account'),
        institution: String(d.institution || 'Bank Institution'),
        accountType: (d.accountType as BankAccount['accountType']) || 'checking',
        lastFour: String(d.lastFour || ''),
        color: String(d.color || '#334155'),
      })),
      fetchOwnedSubcollection<CategoryDefinition>(uid, 'categories', 200, (id, d) => ({
        id,
        name: String(d.name || 'Other'),
        monthlyBudget: typeof d.monthlyBudget === 'number' ? d.monthlyBudget : null,
        kind: (d.kind as CategoryDefinition['kind']) || 'discretionary',
        color: String(d.color || '#334155'),
        description: String(d.description || ''),
      })),
      fetchOwnedSubcollection<BankStatement>(uid, 'statements', 500, (id, d) => ({
        id,
        accountId: String(d.accountId || ''),
        filename: String(d.filename || 'statement.pdf'),
        bankName: String(d.bankName || 'Bank'),
        accountLabel: String(d.accountLabel || 'Account'),
        statementMonth: String(d.statementMonth || ''),
        periodStart: String(d.periodStart || ''),
        periodEnd: String(d.periodEnd || ''),
        currency: String(d.currency || 'EUR'),
        totalOutflow: Number(d.totalOutflow) || 0,
        totalInflow: Number(d.totalInflow) || 0,
        transactionCount: Number(d.transactionCount) || 0,
        uploadedAt: String(d.uploadedAt || timestampToIso(d.createdAt)),
      })),
      fetchOwnedSubcollection<Transaction>(uid, 'transactions', 5000, (id, d) => ({
        id,
        statementId: String(d.statementId || ''),
        accountId: String(d.accountId || ''),
        statementMonth: String(d.statementMonth || ''),
        date: String(d.date || ''),
        merchant: String(d.merchant || ''),
        rawDescription: String(d.rawDescription || ''),
        amount: Number(d.amount) || 0,
        type: d.type === 'credit' ? 'credit' : 'debit',
        category: String(d.category || 'Other'),
        confidence: typeof d.confidence === 'number' ? d.confidence : 0.85,
        classificationSource:
          (d.classificationSource as Transaction['classificationSource']) || 'ml_model',
        notes: typeof d.notes === 'string' && d.notes ? d.notes : undefined,
      })),
      fetchOwnedSubcollection<MerchantRule>(uid, 'merchantRules', 500, (id, d) => ({
        id,
        pattern: String(d.pattern || ''),
        category: String(d.category || 'Other'),
        updatedAt: timestampToIso(d.updatedAt),
        hitCount: Number(d.hitCount) || 1,
      })),
      fetchOwnedSubcollection<SavingsInsight>(uid, 'aiInsights', 100, (id, d) => ({
        id,
        title: String(d.title || ''),
        category: String(d.category || 'Other'),
        opportunityType:
          (d.opportunityType as SavingsInsight['opportunityType']) || 'bill_optimization',
        monthlyImpact: Number(d.monthlyImpact) || 0,
        annualImpact: Number(d.annualImpact) || 0,
        evidence: String(d.evidence || ''),
        recommendation: String(d.recommendation || ''),
        merchants: Array.isArray(d.merchants) ? d.merchants.map(String) : [],
        status: (d.status as SavingsInsight['status']) || 'open',
        source: d.source === 'deterministic' ? 'deterministic' : 'ai_audit',
      })),
    ]);

  // If Firestore accounts/categories were somehow empty, seed defaults
  const ops: BatchOp[] = [];
  let finalAccounts = accounts;
  let finalCategories = categories;

  if (finalAccounts.length === 0) {
    finalAccounts = DEFAULT_ACCOUNTS.map((a) => ({ ...a }));
    for (const acc of finalAccounts) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/accounts`,
        id: acc.id,
        data: buildAccountPayload(uid, acc, true),
      });
    }
  }
  if (finalCategories.length === 0) {
    finalCategories = DEFAULT_CATEGORIES.map((c) => ({ ...c }));
    for (const cat of finalCategories) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/categories`,
        id: cat.id,
        data: buildCategoryPayload(uid, cat, true),
      });
    }
  }

  const gymDefault = DEFAULT_CATEGORIES.find((category) => category.id === 'cat_gym');
  if (
    gymDefault &&
    !finalCategories.some(
      (category) =>
        category.id === gymDefault.id ||
        category.name.trim().toLowerCase() === gymDefault.name.toLowerCase()
    )
  ) {
    finalCategories.push({ ...gymDefault });
    ops.push({
      kind: 'set',
      path: `users/${uid}/categories`,
      id: gymDefault.id,
      data: buildCategoryPayload(uid, gymDefault, true),
    });
  }

  if (
    typeof meta.categoriesSeedVersion !== 'number' ||
    meta.categoriesSeedVersion < LATEST_CATEGORIES_SEED_VERSION
  ) {
    ops.push({
      kind: 'update',
      path: 'users',
      id: uid,
      data: {
        categoriesSeedVersion: LATEST_CATEGORIES_SEED_VERSION,
        updatedAt: serverTimestamp(),
      },
    });
  }

  // If Firestore has 0 statements & 0 rules while local session had data, import local items once
  let importedLocalCount = 0;
  let finalStatements = statements;
  let finalTransactions = transactions;
  let finalRules = merchantRules;
  let finalCurrency = typeof meta.currency === 'string' && meta.currency ? meta.currency : 'EUR';

  if (
    statements.length === 0 &&
    merchantRules.length === 0 &&
    localHasData &&
    localFallbackState
  ) {
    finalStatements = localFallbackState.statements.map((s) => ({ ...s }));
    finalTransactions = localFallbackState.transactions.map((t) => ({ ...t }));
    finalRules = localFallbackState.merchantRules.map((r) => ({ ...r }));
    finalCurrency = localFallbackState.currency || finalCurrency;
    importedLocalCount = finalTransactions.length;

    const existingAccIds = new Set(finalAccounts.map((a) => a.id));
    for (const acc of localFallbackState.accounts) {
      if (!existingAccIds.has(acc.id)) {
        finalAccounts.push({ ...acc });
        ops.push({
          kind: 'set',
          path: `users/${uid}/accounts`,
          id: ensureValidDocId(acc.id, 'acc'),
          data: buildAccountPayload(uid, acc, true),
        });
      }
    }

    const existingCatNames = new Set(finalCategories.map((c) => c.name.toLowerCase()));
    for (const cat of localFallbackState.categories) {
      if (!existingCatNames.has(cat.name.toLowerCase())) {
        finalCategories.push({ ...cat });
        ops.push({
          kind: 'set',
          path: `users/${uid}/categories`,
          id: ensureValidDocId(cat.id, 'cat'),
          data: buildCategoryPayload(uid, cat, true),
        });
      }
    }

    for (const stmt of finalStatements) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/statements`,
        id: ensureValidDocId(stmt.id, 'stmt'),
        data: buildStatementPayload(uid, stmt, true),
      });
    }
    for (const tx of finalTransactions) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/transactions`,
        id: ensureValidDocId(tx.id, 'tx'),
        data: buildTransactionPayload(uid, tx, true),
      });
    }
    for (const rule of finalRules) {
      ops.push({
        kind: 'set',
        path: `users/${uid}/merchantRules`,
        id: ensureValidDocId(rule.id, 'rule'),
        data: buildRulePayload(uid, rule, true),
      });
    }
    if (finalCurrency !== meta.currency) {
      ops.push({
        kind: 'update',
        path: 'users',
        id: uid,
        data: {
          currency: clipText(finalCurrency, 10, 'EUR'),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  if (ops.length > 0) {
    await commitChunkedOps(ops);
  }

  finalStatements.sort((a, b) => b.statementMonth.localeCompare(a.statementMonth));
  finalTransactions.sort((a, b) => b.date.localeCompare(a.date));
  finalRules.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const state: LedgerState = {
    currency: finalCurrency,
    categoriesSeedVersion:
      typeof meta.categoriesSeedVersion === 'number'
        ? meta.categoriesSeedVersion
        : LATEST_CATEGORIES_SEED_VERSION,
    accounts: finalAccounts,
    categories: finalCategories,
    statements: finalStatements,
    transactions: finalTransactions,
    merchantRules: finalRules,
    aiInsights,
    lastAiAuditAt: typeof meta.lastAiAuditAt === 'string' ? meta.lastAiAuditAt : null,
  };

  recomputeStatementTotals(state);

  return { state, importedLocalCount };
}

export async function saveUploadedStatementsToFirestore(
  uid: string,
  params: {
    newStatements: BankStatement[];
    newTransactions: Transaction[];
    nextCurrency?: string;
    previousCurrency?: string;
  }
): Promise<void> {
  const ops: BatchOp[] = [];
  for (const stmt of params.newStatements) {
    ops.push({
      kind: 'set',
      path: `users/${uid}/statements`,
      id: ensureValidDocId(stmt.id, 'stmt'),
      data: buildStatementPayload(uid, stmt, true),
    });
  }
  for (const tx of params.newTransactions) {
    ops.push({
      kind: 'set',
      path: `users/${uid}/transactions`,
      id: ensureValidDocId(tx.id, 'tx'),
      data: buildTransactionPayload(uid, tx, true),
    });
  }
  if (params.nextCurrency && params.nextCurrency !== params.previousCurrency) {
    ops.push({
      kind: 'update',
      path: 'users',
      id: uid,
      data: {
        currency: clipText(params.nextCurrency, 10, 'EUR'),
        updatedAt: serverTimestamp(),
      },
    });
  }
  await commitChunkedOps(ops);
}

export async function deleteStatementFromFirestore(
  uid: string,
  statementId: string,
  transactionIds: string[]
): Promise<void> {
  const ops: BatchOp[] = [
    { kind: 'delete', path: `users/${uid}/statements`, id: statementId },
    ...transactionIds.map((txId) => ({
      kind: 'delete' as const,
      path: `users/${uid}/transactions`,
      id: txId,
    })),
  ];
  await commitChunkedOps(ops);
}

export async function reassignStatementInFirestore(
  uid: string,
  stmt: BankStatement,
  affectedTransactions: Transaction[]
): Promise<void> {
  const ops: BatchOp[] = [
    {
      kind: 'update',
      path: `users/${uid}/statements`,
      id: stmt.id,
      data: {
        accountId: ensureValidDocId(stmt.accountId, 'acc'),
        statementMonth: clipText(stmt.statementMonth, 20, stmt.statementMonth),
        updatedAt: serverTimestamp(),
      },
    },
    ...affectedTransactions.map((tx) => ({
      kind: 'update' as const,
      path: `users/${uid}/transactions`,
      id: tx.id,
      data: {
        accountId: ensureValidDocId(tx.accountId, 'acc'),
        statementMonth: clipText(tx.statementMonth, 20, tx.statementMonth),
        updatedAt: serverTimestamp(),
      },
    })),
  ];
  await commitChunkedOps(ops);
}

export async function createAccountInFirestore(
  uid: string,
  account: BankAccount
): Promise<void> {
  const path = `users/${uid}/accounts`;
  try {
    await setDoc(doc(db, path, account.id), buildAccountPayload(uid, account, true));
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateAccountInFirestore(
  uid: string,
  account: BankAccount
): Promise<void> {
  const path = `users/${uid}/accounts`;
  try {
    await updateDoc(doc(db, path, account.id), {
      name: clipText(account.name, 60, 'Account'),
      institution: clipText(account.institution, 80, 'Bank Institution'),
      accountType: ['checking', 'credit_card', 'savings', 'other'].includes(account.accountType)
        ? account.accountType
        : 'checking',
      lastFour: clipText(account.lastFour, 4, '').replace(/\D/g, '').slice(-4),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createCategoryInFirestore(
  uid: string,
  category: CategoryDefinition
): Promise<void> {
  const path = `users/${uid}/categories`;
  try {
    await setDoc(doc(db, path, category.id), buildCategoryPayload(uid, category, true));
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCategoryBudgetInFirestore(
  uid: string,
  categoryId: string,
  monthlyBudget: number | null
): Promise<void> {
  const path = `users/${uid}/categories`;
  const safeBudget =
    typeof monthlyBudget === 'number' && Number.isFinite(monthlyBudget) && monthlyBudget >= 0
      ? Math.min(100000000, Math.round(monthlyBudget * 100) / 100)
      : null;
  try {
    await updateDoc(doc(db, path, categoryId), {
      monthlyBudget: safeBudget,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function persistTransactionAndRuleChangesInFirestore(
  uid: string,
  params: {
    updatedTransactions: Transaction[];
    createdRules: MerchantRule[];
    updatedRules: MerchantRule[];
    deletedRuleIds: string[];
    updatedStatements: BankStatement[];
  }
): Promise<void> {
  const ops: BatchOp[] = [];
  for (const tx of params.updatedTransactions) {
    ops.push({
      kind: 'update',
      path: `users/${uid}/transactions`,
      id: tx.id,
      data: {
        category: clipText(tx.category, 80, 'Other'),
        confidence: typeof tx.confidence === 'number' ? Math.min(1, Math.max(0, tx.confidence)) : 1,
        classificationSource: tx.classificationSource,
        notes: clipText(tx.notes, 300, ''),
        updatedAt: serverTimestamp(),
      },
    });
  }
  for (const rule of params.createdRules) {
    ops.push({
      kind: 'set',
      path: `users/${uid}/merchantRules`,
      id: ensureValidDocId(rule.id, 'rule'),
      data: buildRulePayload(uid, rule, true),
    });
  }
  for (const rule of params.updatedRules) {
    const pat = clipText(rule.pattern, 100, 'company');
    ops.push({
      kind: 'update',
      path: `users/${uid}/merchantRules`,
      id: rule.id,
      data: {
        pattern: pat.length >= 2 ? pat : `${pat}_`.slice(0, 2),
        category: clipText(rule.category, 80, 'Other'),
        hitCount: Math.max(0, Math.floor(Number(rule.hitCount) || 1)),
        updatedAt: serverTimestamp(),
      },
    });
  }
  for (const ruleId of params.deletedRuleIds) {
    ops.push({
      kind: 'delete',
      path: `users/${uid}/merchantRules`,
      id: ruleId,
    });
  }
  for (const stmt of params.updatedStatements) {
    ops.push({
      kind: 'update',
      path: `users/${uid}/statements`,
      id: stmt.id,
      data: {
        totalOutflow: sanitizeNumber(stmt.totalOutflow, 0, 0),
        totalInflow: sanitizeNumber(stmt.totalInflow, 0, 0),
        updatedAt: serverTimestamp(),
      },
    });
  }
  await commitChunkedOps(ops);
}

export async function deleteRuleFromFirestore(
  uid: string,
  ruleId: string
): Promise<void> {
  const path = `users/${uid}/merchantRules`;
  try {
    await deleteDoc(doc(db, path, ruleId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function replaceAiInsightsInFirestore(
  uid: string,
  oldInsightIds: string[],
  newInsights: SavingsInsight[],
  lastAiAuditAt: string
): Promise<void> {
  const ops: BatchOp[] = [
    ...oldInsightIds.map((id) => ({
      kind: 'delete' as const,
      path: `users/${uid}/aiInsights`,
      id,
    })),
    ...newInsights.map((ins) => ({
      kind: 'set' as const,
      path: `users/${uid}/aiInsights`,
      id: ensureValidDocId(ins.id, 'ai'),
      data: buildInsightPayload(uid, ins, true),
    })),
    {
      kind: 'update',
      path: 'users',
      id: uid,
      data: {
        lastAiAuditAt: clipText(lastAiAuditAt, 40),
        updatedAt: serverTimestamp(),
      },
    },
  ];
  await commitChunkedOps(ops);
}

export async function updateInsightStatusInFirestore(
  uid: string,
  insightId: string,
  status: SavingsInsight['status']
): Promise<void> {
  const path = `users/${uid}/aiInsights`;
  try {
    await updateDoc(doc(db, path, insightId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function resetLedgerInFirestore(
  uid: string,
  params: {
    statementIds: string[];
    transactionIds: string[];
    insightIds: string[];
    ruleIdsToDelete: string[];
  }
): Promise<void> {
  const ops: BatchOp[] = [
    ...params.statementIds.map((id) => ({
      kind: 'delete' as const,
      path: `users/${uid}/statements`,
      id,
    })),
    ...params.transactionIds.map((id) => ({
      kind: 'delete' as const,
      path: `users/${uid}/transactions`,
      id,
    })),
    ...params.insightIds.map((id) => ({
      kind: 'delete' as const,
      path: `users/${uid}/aiInsights`,
      id,
    })),
    ...params.ruleIdsToDelete.map((id) => ({
      kind: 'delete' as const,
      path: `users/${uid}/merchantRules`,
      id,
    })),
    {
      kind: 'update',
      path: 'users',
      id: uid,
      data: {
        lastAiAuditAt: null,
        updatedAt: serverTimestamp(),
      },
    },
  ];
  await commitChunkedOps(ops);
}
