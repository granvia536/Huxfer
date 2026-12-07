import 'dotenv/config';
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  readLedgerState,
  recomputeStatementTotals,
  writeLedgerState,
} from './server/store.ts';
import { filterOutExistingTransactions } from './server/dedup.ts';
import { cleanMerchantName } from './server/localPdfParser.ts';
import {
  extractReadableGeminiError,
  generateAiSavingsAudit,
  parseAndCategorizePdfStatement,
  recategorizeTransactionsBatch,
  type ParserMode,
} from './server/gemini.ts';
import {
  applyLearnedRulesToTransactions,
  buildAuditSummaryPayload,
  buildDeterministicInsights,
  buildForecastReport,
  normalizeMerchantKey,
} from './server/analytics.ts';
import type {
  AccountType,
  BankAccount,
  BankStatement,
  CategoryDefinition,
  CategoryKind,
  LedgerResponse,
  LedgerState,
  MerchantRule,
  SavingsInsight,
  Transaction,
} from './src/types/ledger.ts';

const PORT = 3000;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 12,
  },
});

function buildLedgerResponse(
  state: LedgerState,
  targetMonthIndex: number,
  includeTransfers: boolean,
  selectedAccountId: string | 'all'
): LedgerResponse {
  return {
    state,
    forecast: buildForecastReport(
      state,
      targetMonthIndex,
      includeTransfers,
      selectedAccountId
    ),
    deterministicInsights: buildDeterministicInsights(
      state,
      includeTransfers,
      selectedAccountId
    ),
  };
}

function parseQueryParams(
  req: express.Request,
  state: LedgerState
): {
  targetMonth: number;
  includeTransfers: boolean;
  accountId: string | 'all';
} {
  const rawMonth = Number(req.query.targetMonth);
  const currentNextMonth = ((new Date().getMonth() + 1) % 12) + 1;
  const targetMonth =
    Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12
      ? rawMonth
      : currentNextMonth;
  const includeTransfers = false;
  const rawAcc =
    typeof req.query.accountId === 'string' ? req.query.accountId.trim() : 'all';
  const accountId =
    rawAcc !== 'all' && state.accounts.some((a) => a.id === rawAcc)
      ? rawAcc
      : 'all';
  return { targetMonth, includeTransfers, accountId };
}

function isPdfBuffer(buf: Buffer): boolean {
  if (buf.length < 5) return false;
  return buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

const ALLOWED_KINDS = new Set<CategoryKind>([
  'essential',
  'discretionary',
  'income',
  'transfer',
]);

const ALLOWED_ACCOUNT_TYPES = new Set<AccountType>([
  'checking',
  'credit_card',
  'savings',
  'other',
]);

function resolveAccountIdForStatement(params: {
  state: LedgerState;
  requestedAccountId?: string;
  matchedAccountId: string | null;
  statementAccountType: 'checking' | 'credit_card' | 'savings';
  detectedLastFour: string;
  bankName: string;
  accountLabel: string;
  filename: string;
}): string {
  const {
    state,
    requestedAccountId,
    matchedAccountId,
    statementAccountType,
    detectedLastFour,
    bankName,
    accountLabel,
    filename,
  } = params;

  if (
    requestedAccountId &&
    requestedAccountId !== 'auto' &&
    state.accounts.some((a) => a.id === requestedAccountId)
  ) {
    return requestedAccountId;
  }

  // Determine canonical statement type, prioritizing explicit checking/current indicators
  const combined = `${filename} ${bankName} ${accountLabel}`.toLowerCase();
  const looksCurrentOrDebit =
    combined.includes('current') ||
    combined.includes('checking') ||
    combined.includes('cuenta') ||
    combined.includes('corriente') ||
    combined.includes('iban') ||
    combined.includes('debit') ||
    combined.includes('débito') ||
    combined.includes('debito');

  const looksCreditCard =
    !looksCurrentOrDebit &&
    (statementAccountType === 'credit_card' ||
      combined.includes('credit card') ||
      combined.includes('tarjeta') ||
      combined.includes('crédito') ||
      combined.includes('credito') ||
      combined.includes('amex'));

  const targetType: AccountType = looksCreditCard
    ? 'credit_card'
    : statementAccountType === 'savings'
      ? 'savings'
      : 'checking';

  const compatibleAccounts = state.accounts.filter(
    (a) => a.accountType === targetType
  );
  const candidatePool =
    compatibleAccounts.length > 0 ? compatibleAccounts : state.accounts;

  // 1. Exact lastFour match within compatible accounts (supports 3-6 digit tails)
  if (detectedLastFour) {
    const byLastFour = candidatePool.find(
      (a) =>
        a.lastFour &&
        (a.lastFour === detectedLastFour ||
          (a.lastFour.length >= 3 && detectedLastFour.endsWith(a.lastFour)) ||
          (detectedLastFour.length >= 3 && a.lastFour.endsWith(detectedLastFour)))
    );
    if (byLastFour) return byLastFour.id;

    // If a candidate has NO lastFour yet, prefer an unused slot of compatible type
    const unusedSlot = candidatePool.find((a) => !a.lastFour);
    if (unusedSlot) return unusedSlot.id;
  }

  // 2. Match by Gemini matchedAccountId ONLY if its accountType is compatible
  if (matchedAccountId) {
    const matched = candidatePool.find((a) => a.id === matchedAccountId);
    if (matched) {
      if (
        !detectedLastFour ||
        !matched.lastFour ||
        matched.lastFour === detectedLastFour
      ) {
        return matched.id;
      }
    }
  }

  // 3. Match by institution name if no conflicting lastFour
  const bankLower = bankName.toLowerCase().trim();
  if (bankLower && bankLower !== 'bank statement') {
    const byBank = candidatePool.find(
      (a) =>
        a.institution.toLowerCase().includes(bankLower) &&
        (!detectedLastFour || !a.lastFour || a.lastFour === detectedLastFour)
    );
    if (byBank) return byBank.id;
  }

  // 4. Otherwise pick an empty slot of the compatible type (so Current Account 2 gets the 2nd current account!)
  const emptyCompat = candidatePool.find(
    (a) => !state.statements.some((s) => s.accountId === a.id)
  );
  if (emptyCompat) return emptyCompat.id;

  return candidatePool[0]?.id || state.accounts[0]?.id || 'acc_checking';
}

interface UploadJob {
  id: string;
  status: 'processing' | 'completed' | 'failed';
  stateless: boolean;
  totalFiles: number;
  processedFiles: number;
  currentFile: string;
  statusMessage?: string;
  parserNotices: string[];
  importedTransactionsCount: number;
  skippedDuplicatesCount: number;
  uploadedStatements: BankStatement[];
  importedTransactions: Transaction[];
  updatedAccounts: BankAccount[];
  workingState?: LedgerState;
  error?: string;
  targetMonth: number;
  includeTransfers: boolean;
  accountId: string | 'all';
  createdAt: number;
}

const uploadJobs = new Map<string, UploadJob>();

function pruneOldJobs(): void {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, job] of uploadJobs.entries()) {
    if (job.createdAt < cutoff) {
      uploadJobs.delete(id);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/ledger', (req, res) => {
    const state = readLedgerState();
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Upload one or more PDF bank statements as an async job to avoid proxy timeouts
  app.post('/api/statements/upload', upload.array('files', 12), async (req, res) => {
    try {
      pruneOldJobs();
      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please attach at least one PDF bank statement.' });
        return;
      }

      for (const file of files) {
        if (!isPdfBuffer(file.buffer)) {
          res.status(400).json({
            error: `File "${file.originalname}" is not a valid PDF document.`,
          });
          return;
        }
      }

      const overrideMonthRaw =
        typeof req.body?.statementMonth === 'string'
          ? req.body.statementMonth.trim()
          : '';
      const overrideMonth = /^\d{4}-\d{2}$/.test(overrideMonthRaw)
        ? overrideMonthRaw
        : undefined;

      let fileAccountIds: string[] = [];
      if (typeof req.body?.fileAccountIds === 'string') {
        try {
          const parsedIds = JSON.parse(req.body.fileAccountIds);
          if (Array.isArray(parsedIds)) {
            fileAccountIds = parsedIds.map((x) => String(x));
          }
        } catch {
          fileAccountIds = [];
        }
      }
      const fallbackAccountId =
        typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : 'auto';
      const parserMode: ParserMode =
        req.body?.parserMode === 'local' ? 'local' : 'auto';
      const isStateless = req.body?.stateless === 'true';

      let clientWorkingState: LedgerState | undefined;
      if (isStateless && typeof req.body?.clientContext === 'string') {
        try {
          const parsedCtx = JSON.parse(req.body.clientContext) as Partial<LedgerState>;
          clientWorkingState = {
            currency: typeof parsedCtx.currency === 'string' ? parsedCtx.currency : 'EUR',
            categoriesSeedVersion: parsedCtx.categoriesSeedVersion,
            accounts: Array.isArray(parsedCtx.accounts) ? parsedCtx.accounts : [],
            categories: Array.isArray(parsedCtx.categories) ? parsedCtx.categories : [],
            statements: Array.isArray(parsedCtx.statements) ? parsedCtx.statements : [],
            transactions: Array.isArray(parsedCtx.transactions) ? parsedCtx.transactions : [],
            merchantRules: Array.isArray(parsedCtx.merchantRules) ? parsedCtx.merchantRules : [],
            aiInsights: Array.isArray(parsedCtx.aiInsights) ? parsedCtx.aiInsights : [],
            lastAiAuditAt: typeof parsedCtx.lastAiAuditAt === 'string' ? parsedCtx.lastAiAuditAt : null,
          };
        } catch {
          clientWorkingState = undefined;
        }
      }

      const initialState = clientWorkingState ?? readLedgerState();
      const { targetMonth, includeTransfers, accountId } = parseQueryParams(
        req,
        initialState
      );

      const jobId = `job_${crypto.randomUUID()}`;
      const job: UploadJob = {
        id: jobId,
        status: 'processing',
        stateless: Boolean(clientWorkingState),
        totalFiles: files.length,
        processedFiles: 0,
        currentFile: files[0].originalname,
        parserNotices: [],
        importedTransactionsCount: 0,
        skippedDuplicatesCount: 0,
        uploadedStatements: [],
        importedTransactions: [],
        updatedAccounts: [],
        workingState: clientWorkingState,
        targetMonth,
        includeTransfers,
        accountId,
        createdAt: Date.now(),
      };
      uploadJobs.set(jobId, job);

      // Process PDFs asynchronously in the background
      void (async () => {
        try {
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            job.currentFile = file.originalname;
            job.statusMessage = undefined;
            const requestedAccountId = fileAccountIds[i] || fallbackAccountId;
            const state = job.stateless && job.workingState ? job.workingState : readLedgerState();

            const parsed = await parseAndCategorizePdfStatement({
              pdfBuffer: file.buffer,
              filename: file.originalname,
              categories: state.categories,
              accounts: state.accounts,
              learnedRules: state.merchantRules,
              selectedAccountId: requestedAccountId,
              overrideMonth,
              parserMode,
              onStatusUpdate: (msg) => {
                job.statusMessage = msg;
              },
            });
            if (parsed.parserNotice) {
              job.parserNotices.push(parsed.parserNotice);
            }

            const resolvedAccountId = resolveAccountIdForStatement({
              state,
              requestedAccountId,
              matchedAccountId: parsed.matchedAccountId,
              statementAccountType: parsed.statementAccountType,
              detectedLastFour: parsed.detectedLastFour,
              bankName: parsed.bankName,
              accountLabel: parsed.accountLabel,
              filename: file.originalname,
            });

            const targetAcc = state.accounts.find((a) => a.id === resolvedAccountId);
            if (targetAcc) {
              let accModified = false;
              if (!targetAcc.lastFour && parsed.detectedLastFour) {
                targetAcc.lastFour = parsed.detectedLastFour;
                accModified = true;
              }
              if (
                targetAcc.institution.startsWith('Bank Account') &&
                parsed.bankName &&
                parsed.bankName !== 'Bank Statement'
              ) {
                targetAcc.institution = parsed.bankName;
                accModified = true;
              }
              if (accModified && !job.updatedAccounts.some((a) => a.id === targetAcc.id)) {
                job.updatedAccounts.push({ ...targetAcc });
              }
            }

            const statementId = `stmt_${crypto.randomUUID()}`;
            const rawTransactions: Transaction[] = parsed.transactions.map((t) => {
              const txMonth = overrideMonth
                ? overrideMonth
                : /^\d{4}-\d{2}-\d{2}$/.test(t.date)
                  ? t.date.slice(0, 7)
                  : parsed.statementMonth;
              return {
                id: `tx_${crypto.randomUUID()}`,
                statementId,
                accountId: resolvedAccountId,
                statementMonth: txMonth,
                date: t.date,
                merchant: t.merchant,
                rawDescription: t.rawDescription,
                amount: t.amount,
                type: t.type,
                category: t.category,
                confidence: t.confidence,
                classificationSource: 'ml_model',
              };
            });

            const categorizedTxAll = applyLearnedRulesToTransactions(
              rawTransactions,
              state.merchantRules
            );

            // Skip any entries already imported in previous statements for this account
            const existingForAccount = state.transactions.filter(
              (t) => t.accountId === resolvedAccountId
            );
            const { unique: categorizedTx, skippedCount } =
              filterOutExistingTransactions(existingForAccount, categorizedTxAll);

            if (skippedCount > 0) {
              job.skippedDuplicatesCount += skippedCount;
            }

            if (categorizedTx.length === 0) {
              if (skippedCount > 0) {
                job.parserNotices.push(
                  `${file.originalname}: all ${skippedCount} entries were already imported (0 duplicates added).`
                );
              }
              if (!job.stateless) {
                writeLedgerState(state);
              }
              job.processedFiles = i + 1;
              continue;
            }

            const catKindMap = new Map(
              state.categories.map((c) => [c.name, c.kind])
            );
            const totalOutflow =
              Math.round(
                categorizedTx
                  .filter((t) => {
                    if (t.type !== 'debit') return false;
                    const kind = catKindMap.get(t.category);
                    return kind !== 'income' && kind !== 'transfer';
                  })
                  .reduce((s, t) => s + t.amount, 0) * 100
              ) / 100;
            const totalInflow =
              Math.round(
                categorizedTx
                  .filter((t) => {
                    if (t.type !== 'credit') return false;
                    return catKindMap.get(t.category) !== 'transfer';
                  })
                  .reduce((s, t) => s + t.amount, 0) * 100
              ) / 100;

            const uniqueDates = categorizedTx
              .map((t) => t.date)
              .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
              .sort();

            const stmt: BankStatement = {
              id: statementId,
              accountId: resolvedAccountId,
              filename: file.originalname.slice(0, 140),
              bankName: parsed.bankName,
              accountLabel: parsed.accountLabel,
              statementMonth: parsed.statementMonth,
              periodStart: uniqueDates[0] || parsed.periodStart,
              periodEnd: uniqueDates[uniqueDates.length - 1] || parsed.periodEnd,
              currency: parsed.currency,
              totalOutflow,
              totalInflow,
              transactionCount: categorizedTx.length,
              uploadedAt: new Date().toISOString(),
            };

            if (state.statements.length === 0 && parsed.currency) {
              state.currency = parsed.currency;
            }

            state.statements.push(stmt);
            state.transactions.push(...categorizedTx);
            state.statements.sort((a, b) =>
              b.statementMonth.localeCompare(a.statementMonth)
            );
            state.transactions.sort((a, b) => b.date.localeCompare(a.date));
            if (!job.stateless) {
              writeLedgerState(state);
            }

            job.uploadedStatements.push(stmt);
            job.importedTransactions.push(...categorizedTx);
            job.importedTransactionsCount += categorizedTx.length;
            if (skippedCount > 0) {
              job.parserNotices.push(
                `${file.originalname}: skipped ${skippedCount} previously imported ${skippedCount === 1 ? 'entry' : 'entries'}.`
              );
            }
            job.processedFiles = i + 1;
          }

          job.status = 'completed';
        } catch (err) {
          const { message } = extractReadableGeminiError(err);
          job.status = 'failed';
          job.error = message;
        }
      })();

      res.status(202).json({
        jobId,
        status: job.status,
        totalFiles: job.totalFiles,
        processedFiles: job.processedFiles,
        currentFile: job.currentFile,
      });
    } catch (err) {
      const { status, message } = extractReadableGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Poll upload job status
  app.get('/api/statements/jobs/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '');
    const job = uploadJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Upload job expired or not found.' });
      return;
    }

    if (job.status === 'completed') {
      const state = job.stateless && job.workingState ? job.workingState : readLedgerState();
      const { targetMonth, includeTransfers, accountId } = parseQueryParams(
        req,
        state
      );
      res.json({
        jobId: job.id,
        status: job.status,
        totalFiles: job.totalFiles,
        processedFiles: job.processedFiles,
        currentFile: job.currentFile,
        uploadedStatements: job.uploadedStatements,
        importedTransactions: job.importedTransactions,
        updatedAccounts: job.updatedAccounts,
        importedTransactionsCount: job.importedTransactionsCount,
        skippedDuplicatesCount: job.skippedDuplicatesCount,
        parserNotices: job.parserNotices,
        ...buildLedgerResponse(state, targetMonth, includeTransfers, accountId),
      });
      return;
    }

    if (job.status === 'failed') {
      res.json({
        jobId: job.id,
        status: job.status,
        totalFiles: job.totalFiles,
        processedFiles: job.processedFiles,
        currentFile: job.currentFile,
        error: job.error || 'Failed to process PDF statement.',
      });
      return;
    }

    res.json({
      jobId: job.id,
      status: job.status,
      totalFiles: job.totalFiles,
      processedFiles: job.processedFiles,
      currentFile: job.currentFile,
      statusMessage: job.statusMessage,
    });
  });

  // Delete an uploaded statement and its transactions
  app.delete('/api/statements/:id', (req, res) => {
    const id = String(req.params.id || '');
    const state = readLedgerState();
    const exists = state.statements.some((s) => s.id === id);
    if (!exists) {
      res.status(404).json({ error: 'Statement not found.' });
      return;
    }
    state.statements = state.statements.filter((s) => s.id !== id);
    state.transactions = state.transactions.filter((t) => t.statementId !== id);
    writeLedgerState(state);

    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Update statement account assignment or month
  app.patch('/api/statements/:id', (req, res) => {
    const id = String(req.params.id || '');
    const { accountId: newAccountId, statementMonth } = (req.body ?? {}) as {
      accountId?: string;
      statementMonth?: string;
    };
    const state = readLedgerState();
    const stmt = state.statements.find((s) => s.id === id);
    if (!stmt) {
      res.status(404).json({ error: 'Statement not found.' });
      return;
    }

    if (
      typeof newAccountId === 'string' &&
      state.accounts.some((a) => a.id === newAccountId)
    ) {
      stmt.accountId = newAccountId;
      for (const tx of state.transactions) {
        if (tx.statementId === stmt.id) {
          tx.accountId = newAccountId;
        }
      }
    }

    if (
      typeof statementMonth === 'string' &&
      /^\d{4}-\d{2}$/.test(statementMonth)
    ) {
      stmt.statementMonth = statementMonth;
      for (const tx of state.transactions) {
        if (tx.statementId === stmt.id) {
          tx.statementMonth = statementMonth;
        }
      }
    }

    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Manage bank accounts
  app.post('/api/accounts', (req, res) => {
    const { name, institution, accountType, lastFour, color } = (req.body ??
      {}) as {
      name?: string;
      institution?: string;
      accountType?: AccountType;
      lastFour?: string;
      color?: string;
    };
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 50) : '';
    if (!cleanName) {
      res.status(400).json({ error: 'Account name is required.' });
      return;
    }
    const state = readLedgerState();
    const safeType: AccountType =
      accountType && ALLOWED_ACCOUNT_TYPES.has(accountType)
        ? accountType
        : 'checking';

    const newAccount: BankAccount = {
      id: `acc_${crypto.randomUUID()}`,
      name: cleanName,
      institution:
        typeof institution === 'string' && institution.trim()
          ? institution.trim().slice(0, 60)
          : 'Bank Institution',
      accountType: safeType,
      lastFour:
        typeof lastFour === 'string'
          ? lastFour.replace(/\D/g, '').slice(-4)
          : '',
      color:
        typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color)
          ? color
          : '#334155',
    };
    state.accounts.push(newAccount);
    writeLedgerState(state);

    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  app.patch('/api/accounts/:id', (req, res) => {
    const id = String(req.params.id || '');
    const { name, institution, accountType, lastFour } = (req.body ?? {}) as {
      name?: string;
      institution?: string;
      accountType?: AccountType;
      lastFour?: string;
    };
    const state = readLedgerState();
    const acc = state.accounts.find((a) => a.id === id);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (typeof name === 'string' && name.trim()) {
      acc.name = name.trim().slice(0, 50);
    }
    if (typeof institution === 'string' && institution.trim()) {
      acc.institution = institution.trim().slice(0, 60);
    }
    if (accountType && ALLOWED_ACCOUNT_TYPES.has(accountType)) {
      acc.accountType = accountType;
    }
    if (typeof lastFour === 'string') {
      acc.lastFour = lastFour.replace(/\D/g, '').slice(-4);
    }
    writeLedgerState(state);

    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  app.delete('/api/accounts/:id', (req, res) => {
    const id = String(req.params.id || '');
    const state = readLedgerState();
    if (state.accounts.length <= 1) {
      res.status(400).json({ error: 'At least one account must remain.' });
      return;
    }
    const hasStatements = state.statements.some((s) => s.accountId === id);
    if (hasStatements) {
      res.status(400).json({
        error: 'Delete or reassign statements in this account before removing it.',
      });
      return;
    }
    state.accounts = state.accounts.filter((a) => a.id !== id);
    writeLedgerState(state);

    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Update transaction category (and automatically remember/forget company rules)
  app.patch('/api/transactions/:id', (req, res) => {
    const id = String(req.params.id || '');
    const { category, createRule, applyToMatching, removeRule, rulePattern, notes } =
      (req.body ?? {}) as {
        category?: string;
        createRule?: boolean;
        applyToMatching?: boolean;
        removeRule?: boolean;
        rulePattern?: string;
        notes?: string;
      };

    const state = readLedgerState();
    const txIndex = state.transactions.findIndex((t) => t.id === id);
    if (txIndex === -1) {
      res.status(404).json({ error: 'Transaction not found.' });
      return;
    }

    const targetTx = state.transactions[txIndex];

    if (typeof notes === 'string') {
      targetTx.notes = notes.slice(0, 240);
    }

    const derivedPattern =
      typeof rulePattern === 'string' && rulePattern.trim().length >= 2
        ? normalizeMerchantKey(rulePattern)
        : normalizeMerchantKey(cleanMerchantName(targetTx.merchant || targetTx.rawDescription));

    if (removeRule && derivedPattern.length >= 2) {
      state.merchantRules = state.merchantRules.filter(
        (r) =>
          normalizeMerchantKey(r.pattern) !== derivedPattern &&
          r.pattern.toLowerCase() !== derivedPattern.toLowerCase()
      );
    }

    if (typeof category === 'string' && category.trim()) {
      const validCat = state.categories.find((c) => c.name === category.trim());
      if (!validCat) {
        res.status(400).json({ error: 'Selected category does not exist.' });
        return;
      }
      targetTx.category = validCat.name;
      targetTx.confidence = 1;
      targetTx.classificationSource = 'user_override';

      if (createRule && derivedPattern.length >= 2) {
        const existingRule = state.merchantRules.find(
          (r) =>
            normalizeMerchantKey(r.pattern) === derivedPattern ||
            r.pattern.toLowerCase() === derivedPattern.toLowerCase()
        );
        if (existingRule) {
          existingRule.pattern = derivedPattern;
          existingRule.category = validCat.name;
          existingRule.updatedAt = new Date().toISOString();
          existingRule.hitCount += 1;
        } else {
          const newRule: MerchantRule = {
            id: `rule_${crypto.randomUUID()}`,
            pattern: derivedPattern,
            category: validCat.name,
            updatedAt: new Date().toISOString(),
            hitCount: 1,
          };
          state.merchantRules.unshift(newRule);
        }

        if (applyToMatching) {
          for (const tx of state.transactions) {
            if (tx.id === targetTx.id) continue;
            const rawHay = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
            const normHay = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
            if (rawHay.includes(derivedPattern) || normHay.includes(derivedPattern)) {
              tx.category = validCat.name;
              tx.confidence = 1;
              tx.classificationSource = 'learned_rule';
            }
          }
        }
      }
    }

    recomputeStatementTotals(state);

    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Re-classify ML transactions against current categories (preserves manual overrides)
  app.post('/api/transactions/recategorize', async (req, res) => {
    try {
      const clientState =
        req.body && typeof req.body === 'object' && req.body.state
          ? (req.body.state as LedgerState)
          : null;
      const state = clientState ?? readLedgerState();
      const { targetMonth, includeTransfers, accountId } = parseQueryParams(
        req,
        state
      );

      const candidates = state.transactions.filter(
        (t) =>
          t.classificationSource !== 'user_override' &&
          (accountId === 'all' || t.accountId === accountId)
      );

      if (candidates.length === 0) {
        res.json({
          updatedTransactions: [],
          ...buildLedgerResponse(state, targetMonth, includeTransfers, accountId),
        });
        return;
      }

      const updates = await recategorizeTransactionsBatch({
        transactions: candidates.map((t) => ({
          id: t.id,
          date: t.date,
          merchant: t.merchant,
          rawDescription: t.rawDescription,
          amount: t.amount,
          type: t.type,
        })),
        categories: state.categories,
        learnedRules: state.merchantRules,
      });

      const updateMap = new Map(updates.map((u) => [u.id, u]));
      const beforeCats = new Map(state.transactions.map((t) => [t.id, `${t.category}|${t.classificationSource}`]));
      state.transactions = applyLearnedRulesToTransactions(
        state.transactions.map((tx) => {
          const hit = updateMap.get(tx.id);
          if (!hit || tx.classificationSource === 'user_override') return tx;
          return {
            ...tx,
            category: hit.category,
            confidence: hit.confidence,
            classificationSource: 'ml_model',
          };
        }),
        state.merchantRules
      );
      const updatedTransactions = state.transactions.filter(
        (t) => beforeCats.get(t.id) !== `${t.category}|${t.classificationSource}`
      );

      recomputeStatementTotals(state);

      if (!clientState) {
        writeLedgerState(state);
      }
      res.json({
        updatedTransactions,
        ...buildLedgerResponse(state, targetMonth, includeTransfers, accountId),
      });
    } catch (err) {
      const { status, message } = extractReadableGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Add a custom category
  app.post('/api/categories', (req, res) => {
    const { name, kind, monthlyBudget, description, color } = (req.body ?? {}) as {
      name?: string;
      kind?: CategoryKind;
      monthlyBudget?: number | null;
      description?: string;
      color?: string;
    };

    const cleanName = typeof name === 'string' ? name.trim().slice(0, 48) : '';
    if (!cleanName) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }

    const state = readLedgerState();
    if (
      state.categories.some(
        (c) => c.name.toLowerCase() === cleanName.toLowerCase()
      )
    ) {
      res.status(400).json({ error: 'A category with this name already exists.' });
      return;
    }

    const safeKind: CategoryKind =
      kind && ALLOWED_KINDS.has(kind) ? kind : 'discretionary';
    const safeBudget =
      typeof monthlyBudget === 'number' &&
      Number.isFinite(monthlyBudget) &&
      monthlyBudget >= 0
        ? Math.round(monthlyBudget * 100) / 100
        : null;

    const newCat: CategoryDefinition = {
      id: `cat_${crypto.randomUUID()}`,
      name: cleanName,
      kind: safeKind,
      monthlyBudget: safeBudget,
      color:
        typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color)
          ? color
          : '#334155',
      description:
        typeof description === 'string' && description.trim()
          ? description.trim().slice(0, 140)
          : `Custom ${safeKind} spending category`,
    };

    state.categories.push(newCat);
    writeLedgerState(state);

    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Update category budget or description
  app.patch('/api/categories/:id', (req, res) => {
    const id = String(req.params.id || '');
    const { monthlyBudget, kind, description } = (req.body ?? {}) as {
      monthlyBudget?: number | null;
      kind?: CategoryKind;
      description?: string;
    };

    const state = readLedgerState();
    const cat = state.categories.find((c) => c.id === id);
    if (!cat) {
      res.status(404).json({ error: 'Category not found.' });
      return;
    }

    if (monthlyBudget === null) {
      cat.monthlyBudget = null;
    } else if (
      typeof monthlyBudget === 'number' &&
      Number.isFinite(monthlyBudget) &&
      monthlyBudget >= 0
    ) {
      cat.monthlyBudget = Math.round(monthlyBudget * 100) / 100;
    }

    if (kind && ALLOWED_KINDS.has(kind)) {
      cat.kind = kind;
    }

    if (typeof description === 'string') {
      cat.description = description.trim().slice(0, 160);
    }

    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Create or update a company merchant rule directly in the rules database
  app.post('/api/rules', (req, res) => {
    const { pattern, category, applyToExisting } = (req.body ?? {}) as {
      pattern?: string;
      category?: string;
      applyToExisting?: boolean;
    };

    const rawPattern = typeof pattern === 'string' ? pattern.trim().slice(0, 80) : '';
    const normPattern = normalizeMerchantKey(rawPattern);
    if (rawPattern.length < 2 || normPattern.length < 2) {
      res.status(400).json({
        error: 'Please enter a company name or keyword (at least 2 characters).',
      });
      return;
    }

    const state = readLedgerState();
    const validCat =
      typeof category === 'string'
        ? state.categories.find((c) => c.name === category.trim())
        : undefined;
    if (!validCat) {
      res.status(400).json({ error: 'Selected category does not exist.' });
      return;
    }

    const existingRule = state.merchantRules.find(
      (r) =>
        normalizeMerchantKey(r.pattern) === normPattern ||
        r.pattern.toLowerCase() === rawPattern.toLowerCase()
    );
    if (existingRule) {
      existingRule.pattern = rawPattern;
      existingRule.category = validCat.name;
      existingRule.updatedAt = new Date().toISOString();
      existingRule.hitCount += 1;
    } else {
      state.merchantRules.unshift({
        id: `rule_${crypto.randomUUID()}`,
        pattern: rawPattern,
        category: validCat.name,
        updatedAt: new Date().toISOString(),
        hitCount: 1,
      });
    }

    if (applyToExisting !== false) {
      for (const tx of state.transactions) {
        const rawHay = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
        const normHay = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
        if (
          rawHay.includes(rawPattern.toLowerCase()) ||
          normHay.includes(normPattern)
        ) {
          tx.category = validCat.name;
          tx.confidence = 1;
          tx.classificationSource = 'learned_rule';
        }
      }
      recomputeStatementTotals(state);
    }

    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Update an existing company merchant rule
  app.patch('/api/rules/:id', (req, res) => {
    const id = String(req.params.id || '');
    const { pattern, category, applyToExisting } = (req.body ?? {}) as {
      pattern?: string;
      category?: string;
      applyToExisting?: boolean;
    };

    const state = readLedgerState();
    const rule = state.merchantRules.find((r) => r.id === id);
    if (!rule) {
      res.status(404).json({ error: 'Company rule not found.' });
      return;
    }

    if (typeof pattern === 'string' && pattern.trim().length >= 2) {
      rule.pattern = pattern.trim().slice(0, 80);
    }

    if (typeof category === 'string' && category.trim()) {
      const validCat = state.categories.find((c) => c.name === category.trim());
      if (!validCat) {
        res.status(400).json({ error: 'Selected category does not exist.' });
        return;
      }
      rule.category = validCat.name;
    }

    rule.updatedAt = new Date().toISOString();

    if (applyToExisting !== false) {
      const normPattern = normalizeMerchantKey(rule.pattern);
      for (const tx of state.transactions) {
        const rawHay = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
        const normHay = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
        if (
          rawHay.includes(rule.pattern.toLowerCase()) ||
          (normPattern.length >= 2 && normHay.includes(normPattern))
        ) {
          tx.category = rule.category;
          tx.confidence = 1;
          tx.classificationSource = 'learned_rule';
        }
      }
      recomputeStatementTotals(state);
    }

    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Delete a learned merchant rule
  app.delete('/api/rules/:id', (req, res) => {
    const id = String(req.params.id || '');
    const state = readLedgerState();
    state.merchantRules = state.merchantRules.filter((r) => r.id !== id);
    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Run AI savings audit across uploaded statements
  app.post('/api/insights/analyze', async (req, res) => {
    try {
      const clientState =
        req.body && typeof req.body === 'object' && req.body.state
          ? (req.body.state as LedgerState)
          : null;
      const state = clientState ?? readLedgerState();
      const { targetMonth, includeTransfers, accountId } = parseQueryParams(
        req,
        state
      );
      if (state.transactions.length === 0) {
        res.status(400).json({
          error:
            'Upload at least one bank statement PDF before running a savings audit.',
        });
        return;
      }

      const payload = buildAuditSummaryPayload(
        state,
        includeTransfers,
        accountId
      );
      const suggestions = await generateAiSavingsAudit(payload);

      const newAiInsights: SavingsInsight[] = suggestions.map((s) => ({
        id: `ai_${crypto.randomUUID()}`,
        title: s.title,
        category: s.category,
        opportunityType: s.opportunityType,
        monthlyImpact: s.monthlyImpact,
        annualImpact: s.annualImpact,
        evidence: s.evidence,
        recommendation: s.recommendation,
        merchants: s.merchants,
        status: 'open',
        source: 'ai_audit',
      }));

      state.aiInsights = newAiInsights;
      state.lastAiAuditAt = new Date().toISOString();
      if (!clientState) {
        writeLedgerState(state);
      }

      res.json({
        newAiInsights,
        lastAiAuditAt: state.lastAiAuditAt,
        ...buildLedgerResponse(state, targetMonth, includeTransfers, accountId),
      });
    } catch (err) {
      const { status, message } = extractReadableGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Update AI insight status (open / saved / dismissed)
  app.patch('/api/insights/:id', (req, res) => {
    const id = String(req.params.id || '');
    const status = req.body?.status;
    if (status !== 'open' && status !== 'saved' && status !== 'dismissed') {
      res.status(400).json({ error: 'Invalid insight status.' });
      return;
    }
    const state = readLedgerState();
    const insight = state.aiInsights.find((i) => i.id === id);
    if (!insight) {
      res.status(404).json({ error: 'Insight not found.' });
      return;
    }
    insight.status = status;
    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Reset all uploaded statements & transactions
  app.post('/api/ledger/reset', (req, res) => {
    const state = readLedgerState();
    state.statements = [];
    state.transactions = [];
    state.aiInsights = [];
    state.lastAiAuditAt = null;
    state.updatedAt = new Date().toISOString();
    if (req.body?.clearRules) {
      state.merchantRules = [];
    }
    writeLedgerState(state);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      state
    );
    res.json(buildLedgerResponse(state, targetMonth, includeTransfers, accountId));
  });

  // Restore a full ledger backup JSON onto the server ledger store
  app.post('/api/ledger/restore', (req, res) => {
    const incomingState = req.body?.state as Partial<LedgerState> | undefined;
    if (
      !incomingState ||
      !Array.isArray(incomingState.accounts) ||
      !Array.isArray(incomingState.categories) ||
      !Array.isArray(incomingState.transactions)
    ) {
      res.status(400).json({ error: 'Invalid backup payload.' });
      return;
    }
    const current = readLedgerState();
    const restored: LedgerState = {
      currency: typeof incomingState.currency === 'string' && incomingState.currency ? incomingState.currency : current.currency,
      categoriesSeedVersion: current.categoriesSeedVersion,
      updatedAt:
        typeof incomingState.updatedAt === 'string' && incomingState.updatedAt
          ? incomingState.updatedAt
          : new Date().toISOString(),
      accounts: incomingState.accounts,
      categories: incomingState.categories,
      statements: Array.isArray(incomingState.statements) ? incomingState.statements : [],
      transactions: incomingState.transactions,
      merchantRules: Array.isArray(incomingState.merchantRules) ? incomingState.merchantRules : [],
      aiInsights: Array.isArray(incomingState.aiInsights) ? incomingState.aiInsights : [],
      lastAiAuditAt: typeof incomingState.lastAiAuditAt === 'string' ? incomingState.lastAiAuditAt : null,
    };
    recomputeStatementTotals(restored);
    writeLedgerState(restored);
    const { targetMonth, includeTransfers, accountId } = parseQueryParams(
      req,
      restored
    );
    res.json(buildLedgerResponse(restored, targetMonth, includeTransfers, accountId));
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err instanceof multer.MulterError) {
        res.status(400).json({
          error:
            err.code === 'LIMIT_FILE_SIZE'
              ? 'PDF file exceeds the 20 MB size limit.'
              : err.message,
        });
        return;
      }
      if (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Internal server error',
        });
        return;
      }
      next();
    }
  );

  const isProd =
    process.env.NODE_ENV === 'production' &&
    fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));

  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Huxfer server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
