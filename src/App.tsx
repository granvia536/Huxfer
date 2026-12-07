import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  Download,
  FileSpreadsheet,
  HardDrive,
  ListTree,
  Menu,
  PieChart,
  PiggyBank,
  RotateCcw,
  Save,
  Upload,
  X,
} from 'lucide-react';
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
} from './types/ledger';
import {
  applyLearnedRulesToTransactions,
  buildDeterministicInsights,
  buildForecastReport,
  normalizeMerchantKey,
} from '../server/analytics';
import { cleanMerchantName, recomputeStatementTotals } from './utils/ledgerDefaults';
import { parsePdfStatementLocally } from '../server/localPdfParser';
import { filterOutExistingTransactions } from '../server/dedup';
import {
  type BackupPreferences,
  downloadBackupFile,
  getBackupPreferences,
  getCurrentYearMonth,
  hasUserLedgerData,
  loadLocalLedgerState,
  markExplicitLedgerReset,
  normalizeLedgerState,
  parseBackupFileText,
  persistStateToAllLocalStores,
  saveBackupPreferences,
  saveLocalLedgerState,
} from './services/localLedger';
import { BackupModal, LocalBackupPanel } from './components/LocalBackupPanel';
import { MonthlySpendingPieSection } from './components/MonthlySpendingPieSection';
import { SplitTransactionModal } from './components/SplitTransactionModal';
import { UploadStatementsPanel } from './components/UploadStatementsPanel';
import { AccountsCoverageSection } from './components/AccountsCoverageSection';
import { MonthlyExpensesView } from './components/MonthlyExpensesView';
import { TransactionsLedgerView } from './components/TransactionsLedgerView';
import { ForecastView } from './components/ForecastView';
import { SavingsInsightsView } from './components/SavingsInsightsView';
import { formatWholeCurrency } from './utils/format';

type NavTab = 'overview' | 'expenses' | 'forecast' | 'ledger' | 'insights';

interface BackupNotice {
  message: string;
  isError?: boolean;
  canRedownload?: boolean;
}

export default function App() {
  const defaultNextMonth = ((new Date().getMonth() + 1) % 12) + 1;

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [targetMonth, setTargetMonth] = useState<number>(defaultNextMonth);
  const [requestedExpenseMonth, setRequestedExpenseMonth] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | 'all'>('all');
  const [includeTransfers, setIncludeTransfers] = useState<boolean>(false);

  const [ledgerState, setLedgerState] = useState<LedgerState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [backupPrefs, setBackupPrefs] = useState<BackupPreferences>(() =>
    getBackupPreferences()
  );
  const [backupModalOpen, setBackupModalOpen] = useState<boolean>(false);
  const [backupNotice, setBackupNotice] = useState<BackupNotice | null>(null);
  const [isSavingLocally, setIsSavingLocally] = useState<boolean>(false);
  const [justSavedLocally, setJustSavedLocally] = useState<boolean>(false);
  const [lastLocalSavedAt, setLastLocalSavedAt] = useState<string | null>(null);
  const [splitTargetTx, setSplitTargetTx] = useState<Transaction | null>(null);
  const autoBackupCheckedRef = useRef<boolean>(false);
  const uploadSectionRef = useRef<HTMLDivElement | null>(null);

  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [isRecategorizing, setIsRecategorizing] = useState<boolean>(false);
  const [recategorizeError, setRecategorizeError] = useState<string | null>(null);

  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const isNetworkError = (err: unknown): boolean => {
    if (!(err instanceof Error)) return false;
    const msg = err.message.toLowerCase();
    return (
      err.name === 'TypeError' ||
      msg.includes('failed to fetch') ||
      msg.includes('load failed') ||
      msg.includes('networkerror') ||
      msg.includes('network request failed')
    );
  };

  const formatClientError = (err: unknown, fallback: string): string => {
    if (isNetworkError(err)) {
      return 'Could not reach the server (temporary network drop or server waking up). Please tap Analyze again—your queued PDF is still ready.';
    }
    if (err instanceof Error && err.message) {
      try {
        const parsed = JSON.parse(err.message) as { error?: string };
        if (parsed && typeof parsed.error === 'string') {
          return parsed.error;
        }
      } catch {
        // Not JSON
      }
      return err.message;
    }
    return fallback;
  };

  const commitLedgerState = useCallback(async (nextState: LedgerState) => {
    const stamped: LedgerState = {
      ...nextState,
      updatedAt: new Date().toISOString(),
    };
    setLedgerState(stamped);
    await saveLocalLedgerState(stamped);
    setLastLocalSavedAt(stamped.updatedAt ?? null);
  }, []);

  const fetchLedger = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await loadLocalLedgerState();
      setLedgerState(loaded);
      setLastLocalSavedAt(loaded.updatedAt ?? null);
    } catch (err) {
      setLoadError(formatClientError(err, 'Unable to load local ledger.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLedger();
  }, [fetchLedger]);

  // Trigger automatic monthly backup download once per calendar month if enabled & data exists
  const maybeRunMonthlyAutoBackup = useCallback(
    (currentState: LedgerState, currentPrefs: BackupPreferences) => {
      const currentYm = getCurrentYearMonth();
      if (
        !currentPrefs.autoMonthlyEnabled ||
        !hasUserLedgerData(currentState) ||
        currentPrefs.lastAutoBackupMonth === currentYm
      ) {
        return;
      }
      try {
        const { filename, prefs } = downloadBackupFile(
          currentState,
          `huxfer-monthly-backup-${currentYm}.json`
        );
        setBackupPrefs(prefs);
        setBackupNotice({
          message: `Monthly backup saved (${filename}). Keep this file if you upgrade to a new phone.`,
          canRedownload: true,
        });
      } catch {
        // Ignore silent auto-download failure; user can still save manually
      }
    },
    []
  );

  useEffect(() => {
    if (!loading && ledgerState && !autoBackupCheckedRef.current) {
      autoBackupCheckedRef.current = true;
      maybeRunMonthlyAutoBackup(ledgerState, backupPrefs);
    }
  }, [loading, ledgerState, backupPrefs, maybeRunMonthlyAutoBackup]);

  const data: LedgerResponse | null = useMemo(() => {
    if (!ledgerState) return null;
    return {
      state: ledgerState,
      forecast: buildForecastReport(
        ledgerState,
        targetMonth,
        includeTransfers,
        selectedAccountId
      ),
      deterministicInsights: buildDeterministicInsights(
        ledgerState,
        includeTransfers,
        selectedAccountId
      ),
    };
  }, [ledgerState, targetMonth, includeTransfers, selectedAccountId]);

  const handleToggleAutoMonthly = (enabled: boolean) => {
    const nextPrefs = saveBackupPreferences({
      ...backupPrefs,
      autoMonthlyEnabled: enabled,
    });
    setBackupPrefs(nextPrefs);
    if (enabled && ledgerState && hasUserLedgerData(ledgerState)) {
      maybeRunMonthlyAutoBackup(ledgerState, nextPrefs);
    }
  };

  const handleSaveAllLocally = useCallback(async () => {
    if (!ledgerState || isSavingLocally) return;
    setIsSavingLocally(true);
    try {
      const result = await persistStateToAllLocalStores(ledgerState);
      setLedgerState((prev) =>
        prev ? { ...prev, updatedAt: result.savedAt } : prev
      );
      setLastLocalSavedAt(result.savedAt);
      setJustSavedLocally(true);
      setTimeout(() => setJustSavedLocally(false), 2600);
      setBackupNotice({
        message: `All ${ledgerState.statements.length} statements, ${ledgerState.transactions.length} entries, and ${ledgerState.categories.length} categories saved locally on this device.`,
        canRedownload: hasUserLedgerData(ledgerState),
      });
    } catch (err) {
      setBackupNotice({
        message: formatClientError(err, 'Could not save data locally.'),
        isError: true,
      });
    } finally {
      setIsSavingLocally(false);
    }
  }, [ledgerState, isSavingLocally]);

  const handleSaveBackupNow = () => {
    if (!ledgerState) return;
    const { filename, prefs } = downloadBackupFile(ledgerState);
    setBackupPrefs(prefs);
    setBackupNotice({
      message: `Saved backup file ${filename}. Copy it to a new phone anytime to keep all categories, rules, and transactions.`,
      canRedownload: true,
    });
  };

  const handleRestoreBackupFile = async (file: File) => {
    try {
      const text = await file.text();
      const restoredState = parseBackupFileText(text);
      await commitLedgerState(restoredState);
      setSelectedAccountId('all');
      setBackupNotice({
        message: `Restored backup (${restoredState.statements.length} statements, ${restoredState.transactions.length} transactions, ${restoredState.categories.length} categories).`,
      });
    } catch (err) {
      setBackupNotice({
        message: formatClientError(err, 'Could not restore backup file.'),
        isError: true,
      });
    }
  };

  const handleUploadFiles = async (
    items: Array<{ file: File; accountId: string }>,
    overrideMonth?: string,
    _parserMode: 'auto' | 'local' = 'local'
  ): Promise<boolean> => {
    if (!ledgerState || items.length === 0 || isUploading) return false;

    setIsUploading(true);
    setUploadError(null);
    setUploadSuccess(null);
    let workingState: LedgerState = {
      ...ledgerState,
      accounts: ledgerState.accounts.map((account) => ({ ...account })),
      statements: [...ledgerState.statements],
      transactions: [...ledgerState.transactions],
    };
    let importedCount = 0;
    let duplicateCount = 0;
    const notices: string[] = [];

    try {
      for (let index = 0; index < items.length; index += 1) {
        const { file, accountId: requestedAccountId } = items[index];
        setUploadProgress(`Reading ${index + 1} of ${items.length}: ${file.name}`);

        if (file.size < 8 || file.size > 20 * 1024 * 1024) {
          notices.push(`${file.name}: file must be a PDF no larger than 20 MB.`);
          continue;
        }

        const bytes = new Uint8Array(await file.arrayBuffer());
        const signature = new TextDecoder().decode(bytes.subarray(0, 5));
        if (signature !== '%PDF-') {
          notices.push(`${file.name}: this file is not a valid PDF.`);
          continue;
        }

        const parsed = await parsePdfStatementLocally({
          pdfBuffer: bytes,
          filename: file.name,
          categories: workingState.categories,
          accounts: workingState.accounts,
          learnedRules: workingState.merchantRules,
          overrideMonth:
            overrideMonth && /^\d{4}-\d{2}$/.test(overrideMonth)
              ? overrideMonth
              : undefined,
        });

        if (!parsed || parsed.transactions.length === 0) {
          notices.push(
            `${file.name}: no readable transaction rows were found. This parser needs selectable text; scanned/image-only PDFs need OCR.`
          );
          continue;
        }

        const selectedAccount = workingState.accounts.find(
          (account) => account.id === requestedAccountId
        );
        const matchedAccount = parsed.matchedAccountId
          ? workingState.accounts.find((account) => account.id === parsed.matchedAccountId)
          : undefined;
        const detectedTail = parsed.detectedLastFour || '';
        const compatible = workingState.accounts.filter((account) =>
          parsed.statementAccountType === 'credit_card'
            ? account.accountType === 'credit_card'
            : parsed.statementAccountType === 'savings'
              ? account.accountType === 'savings'
              : account.accountType === 'checking'
        );
        const tailMatch = detectedTail
          ? compatible.find(
              (account) =>
                account.lastFour &&
                (account.lastFour === detectedTail ||
                  detectedTail.endsWith(account.lastFour) ||
                  account.lastFour.endsWith(detectedTail))
            )
          : undefined;
        const bankMatch =
          parsed.bankName && parsed.bankName !== 'Bank Statement'
            ? compatible.find((account) =>
                account.institution.toLowerCase().includes(parsed.bankName.toLowerCase())
              )
            : undefined;
        const resolvedAccount =
          (requestedAccountId !== 'auto' ? selectedAccount : undefined) ||
          tailMatch ||
          (matchedAccount && compatible.some((account) => account.id === matchedAccount.id)
            ? matchedAccount
            : undefined) ||
          bankMatch ||
          compatible[0] ||
          workingState.accounts[0];

        if (!resolvedAccount) {
          notices.push(`${file.name}: create an account before importing statements.`);
          continue;
        }

        const accountIndex = workingState.accounts.findIndex(
          (account) => account.id === resolvedAccount.id
        );
        const account = { ...workingState.accounts[accountIndex] };
        if (!account.lastFour && detectedTail) account.lastFour = detectedTail;
        if (
          account.institution.startsWith('Bank Account') &&
          parsed.bankName &&
          parsed.bankName !== 'Bank Statement'
        ) {
          account.institution = parsed.bankName;
        }
        workingState.accounts[accountIndex] = account;

        const statementId = `stmt_${crypto.randomUUID()}`;
        const monthOverride =
          overrideMonth && /^\d{4}-\d{2}$/.test(overrideMonth)
            ? overrideMonth
            : undefined;
        const rawTransactions: Transaction[] = parsed.transactions.map((transaction) => ({
          id: `tx_${crypto.randomUUID()}`,
          statementId,
          accountId: resolvedAccount.id,
          statementMonth:
            monthOverride ||
            (/^\d{4}-\d{2}-\d{2}$/.test(transaction.date)
              ? transaction.date.slice(0, 7)
              : parsed.statementMonth),
          date: transaction.date,
          merchant: transaction.merchant,
          rawDescription: transaction.rawDescription,
          amount: transaction.amount,
          type: transaction.type,
          category: transaction.category,
          confidence: transaction.confidence,
          classificationSource: 'ml_model',
        }));
        const categorized = applyLearnedRulesToTransactions(
          rawTransactions,
          workingState.merchantRules
        );
        const existingForAccount = workingState.transactions.filter(
          (transaction) => transaction.accountId === resolvedAccount.id
        );
        const { unique, skippedCount } = filterOutExistingTransactions(
          existingForAccount,
          categorized
        );
        duplicateCount += skippedCount;

        if (unique.length === 0) {
          notices.push(`${file.name}: all ${skippedCount} transactions were already imported.`);
          continue;
        }

        const categoryKinds = new Map(
          workingState.categories.map((category) => [category.name, category.kind])
        );
        const totalOutflow = Math.round(
          unique
            .filter(
              (transaction) =>
                transaction.type === 'debit' &&
                categoryKinds.get(transaction.category) !== 'income' &&
                categoryKinds.get(transaction.category) !== 'transfer'
            )
            .reduce((sum, transaction) => sum + transaction.amount, 0) * 100
        ) / 100;
        const totalInflow = Math.round(
          unique
            .filter(
              (transaction) =>
                transaction.type === 'credit' &&
                categoryKinds.get(transaction.category) !== 'transfer'
            )
            .reduce((sum, transaction) => sum + transaction.amount, 0) * 100
        ) / 100;
        const dates = unique
          .map((transaction) => transaction.date)
          .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
          .sort();
        const statement: BankStatement = {
          id: statementId,
          accountId: resolvedAccount.id,
          filename: file.name.slice(0, 140),
          bankName: parsed.bankName,
          accountLabel: parsed.accountLabel,
          statementMonth: parsed.statementMonth,
          periodStart: dates[0] || parsed.periodStart,
          periodEnd: dates[dates.length - 1] || parsed.periodEnd,
          currency: parsed.currency,
          totalOutflow,
          totalInflow,
          transactionCount: unique.length,
          uploadedAt: new Date().toISOString(),
        };

        if (workingState.statements.length === 0 && parsed.currency) {
          workingState.currency = parsed.currency;
        }
        workingState.statements = [...workingState.statements, statement].sort(
          (a, b) => b.statementMonth.localeCompare(a.statementMonth)
        );
        workingState.transactions = [...workingState.transactions, ...unique].sort(
          (a, b) => b.date.localeCompare(a.date)
        );
        importedCount += unique.length;
      }

      if (importedCount > 0) {
        recomputeStatementTotals(workingState);
        await commitLedgerState(workingState);
        setUploadSuccess(
          `Imported ${importedCount} transactions from ${items.length} selected PDF(s) and saved them on this phone.` +
            (duplicateCount > 0 ? ` Skipped ${duplicateCount} previously imported duplicates.` : '')
        );
      }
      if (notices.length > 0) {
        setUploadError(notices.join(' '));
      }
      if (importedCount === 0 && notices.length === 0) {
        setUploadError('No new transactions were imported.');
      }
      return importedCount > 0;
    } catch (err) {
      setUploadError(
        formatClientError(err, 'The PDF could not be processed on this device.')
      );
      return false;
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleRunAiAudit = async () => {
    setAuditError(
      'The deep savings audit uses the online Huxfer AI service and is unavailable offline. Your automatic local spending insights remain available.'
    );
  };

  const handleRecategorize = async () => {
    if (!ledgerState) return;
    setIsRecategorizing(true);
    setRecategorizeError(null);
    try {
      const nextState: LedgerState = {
        ...ledgerState,
        transactions: applyLearnedRulesToTransactions(
          ledgerState.transactions,
          ledgerState.merchantRules
        ),
      };
      recomputeStatementTotals(nextState);
      await commitLedgerState(nextState);
    } catch (err) {
      setRecategorizeError(
        formatClientError(err, 'Unable to reapply saved company rules.')
      );
    } finally {
      setIsRecategorizing(false);
    }
  };

  const handleUpdateTransactionCategory = async (
    txId: string,
    category: string,
    createRule = false,
    applyToMatching = false,
    removeRule = false
  ) => {
    if (!ledgerState) return;
    const targetTx = ledgerState.transactions.find((t) => t.id === txId);
    if (!targetTx) return;
    const validCat = ledgerState.categories.find((c) => c.name === category.trim());
    if (!validCat) return;

    const nextTransactions = ledgerState.transactions.map((t) => ({ ...t }));
    const nextRules = ledgerState.merchantRules.map((r) => ({ ...r }));
    const nextStatements = ledgerState.statements.map((s) => ({ ...s }));

    const derivedPattern = normalizeMerchantKey(
      cleanMerchantName(targetTx.merchant || targetTx.rawDescription)
    );

    if (removeRule && derivedPattern.length >= 2) {
      for (let i = nextRules.length - 1; i >= 0; i--) {
        const r = nextRules[i];
        if (
          normalizeMerchantKey(r.pattern) === derivedPattern ||
          r.pattern.toLowerCase() === derivedPattern.toLowerCase()
        ) {
          nextRules.splice(i, 1);
        }
      }
    }

    const mainTx = nextTransactions.find((t) => t.id === txId);
    if (mainTx) {
      mainTx.category = validCat.name;
      mainTx.confidence = 1;
      mainTx.classificationSource = 'user_override';
    }

    if (createRule && derivedPattern.length >= 2) {
      const existingRule = nextRules.find(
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
        nextRules.unshift({
          id: `rule_${crypto.randomUUID()}`,
          pattern: derivedPattern,
          category: validCat.name,
          updatedAt: new Date().toISOString(),
          hitCount: 1,
        });
      }

      if (applyToMatching) {
        for (const tx of nextTransactions) {
          if (tx.id === txId) continue;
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

    const nextState: LedgerState = {
      ...ledgerState,
      transactions: nextTransactions,
      merchantRules: nextRules,
      statements: nextStatements,
    };
    recomputeStatementTotals(nextState);
    await commitLedgerState(nextState);
  };

  const handleConfirmSplit = async (params: {
    sourceTxIds: string[];
    templateTx: Transaction;
    splitGroupId: string;
    totalAmount: number;
    parts: Array<{ category: string; amount: number; notes?: string }>;
  }) => {
    if (!ledgerState) return;
    const { sourceTxIds, templateTx, splitGroupId, totalAmount, parts } = params;
    const sourceSet = new Set(sourceTxIds);
    const firstIndex = ledgerState.transactions.findIndex((t) => sourceSet.has(t.id));
    if (firstIndex === -1) return;

    const remaining = ledgerState.transactions.filter((t) => !sourceSet.has(t.id));
    const removedBefore = ledgerState.transactions
      .slice(0, firstIndex)
      .filter((t) => sourceSet.has(t.id)).length;
    const insertIndex = Math.max(0, firstIndex - removedBefore);

    const newEntries: Transaction[] = parts.map((part) => ({
      id: `tx_${crypto.randomUUID()}`,
      statementId: templateTx.statementId,
      accountId: templateTx.accountId,
      statementMonth: templateTx.statementMonth,
      date: templateTx.date,
      merchant: templateTx.merchant,
      rawDescription: templateTx.rawDescription,
      amount: Math.round(part.amount * 100) / 100,
      type: templateTx.type,
      category: part.category,
      confidence: 1,
      classificationSource: 'user_override',
      notes: part.notes,
      splitGroupId,
      splitTotalAmount: Math.round(totalAmount * 100) / 100,
    }));

    const nextTransactions = [
      ...remaining.slice(0, insertIndex),
      ...newEntries,
      ...remaining.slice(insertIndex),
    ];

    const txCountByStmt = new Map<string, number>();
    for (const tx of nextTransactions) {
      txCountByStmt.set(tx.statementId, (txCountByStmt.get(tx.statementId) ?? 0) + 1);
    }

    const nextStatements = ledgerState.statements.map((s) => ({
      ...s,
      transactionCount: txCountByStmt.get(s.id) ?? 0,
    }));

    const nextState: LedgerState = {
      ...ledgerState,
      transactions: nextTransactions,
      statements: nextStatements,
    };
    recomputeStatementTotals(nextState);
    await commitLedgerState(nextState);
  };

  const handleMergeSplit = async (params: {
    splitGroupId: string;
    category: string;
  }) => {
    if (!ledgerState) return;
    const { splitGroupId, category } = params;
    const members = ledgerState.transactions.filter(
      (t) => t.splitGroupId === splitGroupId
    );
    if (members.length < 2) return;

    const firstIndex = ledgerState.transactions.findIndex(
      (t) => t.splitGroupId === splitGroupId
    );
    const primary = members[0];
    const mergedAmount =
      Math.round(members.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;

    const mergedTx: Transaction = {
      id: primary.id,
      statementId: primary.statementId,
      accountId: primary.accountId,
      statementMonth: primary.statementMonth,
      date: primary.date,
      merchant: primary.merchant,
      rawDescription: primary.rawDescription,
      amount: mergedAmount,
      type: primary.type,
      category,
      confidence: 1,
      classificationSource: 'user_override',
    };

    const remaining = ledgerState.transactions.filter(
      (t) => t.splitGroupId !== splitGroupId
    );
    const nextTransactions = [
      ...remaining.slice(0, Math.max(0, firstIndex)),
      mergedTx,
      ...remaining.slice(Math.max(0, firstIndex)),
    ];

    const txCountByStmt = new Map<string, number>();
    for (const tx of nextTransactions) {
      txCountByStmt.set(tx.statementId, (txCountByStmt.get(tx.statementId) ?? 0) + 1);
    }

    const nextStatements = ledgerState.statements.map((s) => ({
      ...s,
      transactionCount: txCountByStmt.get(s.id) ?? 0,
    }));

    const nextState: LedgerState = {
      ...ledgerState,
      transactions: nextTransactions,
      statements: nextStatements,
    };
    recomputeStatementTotals(nextState);
    await commitLedgerState(nextState);
  };

  const handleAddCategory = async (cat: {
    name: string;
    kind: CategoryKind;
    monthlyBudget: number | null;
    description: string;
  }) => {
    if (!ledgerState) return;
    const cleanName = cat.name.trim().slice(0, 48);
    if (!cleanName) throw new Error('Category name is required.');
    if (
      ledgerState.categories.some(
        (c) => c.name.toLowerCase() === cleanName.toLowerCase()
      )
    ) {
      throw new Error('A category with this name already exists.');
    }
    const newCat: CategoryDefinition = {
      id: `cat_${crypto.randomUUID()}`,
      name: cleanName,
      kind: cat.kind,
      monthlyBudget:
        typeof cat.monthlyBudget === 'number' &&
        Number.isFinite(cat.monthlyBudget) &&
        cat.monthlyBudget >= 0
          ? Math.round(cat.monthlyBudget * 100) / 100
          : null,
      color: '#334155',
      description:
        cat.description.trim().slice(0, 140) ||
        `Custom ${cat.kind} spending category`,
    };
    await commitLedgerState({
      ...ledgerState,
      categories: [...ledgerState.categories, newCat],
    });
  };

  const handleUpdateCategoryBudget = async (id: string, monthlyBudget: number | null) => {
    if (!ledgerState) return;
    await commitLedgerState({
      ...ledgerState,
      categories: ledgerState.categories.map((c) =>
        c.id === id ? { ...c, monthlyBudget } : c
      ),
    });
  };

  const handleAddRule = async (rule: {
    pattern: string;
    category: string;
    applyToExisting?: boolean;
  }) => {
    if (!ledgerState) return;
    const rawPattern = rule.pattern.trim().slice(0, 80);
    const normPattern = normalizeMerchantKey(rawPattern);
    if (rawPattern.length < 2 || normPattern.length < 2) {
      throw new Error('Please enter a company name or keyword (at least 2 characters).');
    }
    const validCat = ledgerState.categories.find((c) => c.name === rule.category.trim());
    if (!validCat) throw new Error('Selected category does not exist.');

    const nextRules = ledgerState.merchantRules.map((r) => ({ ...r }));
    const nextTransactions = ledgerState.transactions.map((t) => ({ ...t }));
    const nextStatements = ledgerState.statements.map((s) => ({ ...s }));

    const existingRule = nextRules.find(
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
      const created: MerchantRule = {
        id: `rule_${crypto.randomUUID()}`,
        pattern: rawPattern,
        category: validCat.name,
        updatedAt: new Date().toISOString(),
        hitCount: 1,
      };
      nextRules.unshift(created);
    }

    if (rule.applyToExisting !== false) {
      for (const tx of nextTransactions) {
        const rawHay = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
        const normHay = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
        if (rawHay.includes(rawPattern.toLowerCase()) || normHay.includes(normPattern)) {
          tx.category = validCat.name;
          tx.confidence = 1;
          tx.classificationSource = 'learned_rule';
        }
      }
    }

    const nextState: LedgerState = {
      ...ledgerState,
      merchantRules: nextRules,
      transactions: nextTransactions,
      statements: nextStatements,
    };
    recomputeStatementTotals(nextState);
    await commitLedgerState(nextState);
  };

  const handleUpdateRule = async (
    id: string,
    updates: { pattern?: string; category?: string; applyToExisting?: boolean }
  ) => {
    if (!ledgerState) return;
    const nextRules = ledgerState.merchantRules.map((r) => ({ ...r }));
    const rule = nextRules.find((r) => r.id === id);
    if (!rule) throw new Error('Company rule not found.');

    if (typeof updates.pattern === 'string' && updates.pattern.trim().length >= 2) {
      rule.pattern = updates.pattern.trim().slice(0, 80);
    }
    if (typeof updates.category === 'string' && updates.category.trim()) {
      const validCat = ledgerState.categories.find(
        (c) => c.name === updates.category!.trim()
      );
      if (!validCat) throw new Error('Selected category does not exist.');
      rule.category = validCat.name;
    }
    rule.updatedAt = new Date().toISOString();

    const nextTransactions = ledgerState.transactions.map((t) => ({ ...t }));
    const nextStatements = ledgerState.statements.map((s) => ({ ...s }));

    if (updates.applyToExisting !== false) {
      const normPattern = normalizeMerchantKey(rule.pattern);
      for (const tx of nextTransactions) {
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
    }

    const nextState: LedgerState = {
      ...ledgerState,
      merchantRules: nextRules,
      transactions: nextTransactions,
      statements: nextStatements,
    };
    recomputeStatementTotals(nextState);
    await commitLedgerState(nextState);
  };

  const handleDeleteRule = async (id: string) => {
    if (!ledgerState) return;
    await commitLedgerState({
      ...ledgerState,
      merchantRules: ledgerState.merchantRules.filter((r) => r.id !== id),
    });
  };

  const handleUpdateAccount = async (
    id: string,
    updates: {
      name?: string;
      institution?: string;
      accountType?: AccountType;
      lastFour?: string;
    }
  ) => {
    if (!ledgerState) return;
    const existing = ledgerState.accounts.find((a) => a.id === id);
    if (!existing) return;
    const updated: BankAccount = {
      ...existing,
      name: updates.name?.trim() ? updates.name.trim().slice(0, 50) : existing.name,
      institution: updates.institution?.trim()
        ? updates.institution.trim().slice(0, 60)
        : existing.institution,
      accountType: updates.accountType ?? existing.accountType,
      lastFour:
        typeof updates.lastFour === 'string'
          ? updates.lastFour.replace(/\D/g, '').slice(-4)
          : existing.lastFour,
    };
    await commitLedgerState({
      ...ledgerState,
      accounts: ledgerState.accounts.map((a) => (a.id === id ? updated : a)),
    });
  };

  const handleAddAccount = async (acc: {
    name: string;
    institution: string;
    accountType: AccountType;
    lastFour: string;
  }) => {
    if (!ledgerState) return;
    const cleanName = acc.name.trim().slice(0, 50);
    if (!cleanName) throw new Error('Account name is required.');
    const newAcc: BankAccount = {
      id: `acc_${crypto.randomUUID()}`,
      name: cleanName,
      institution: acc.institution.trim().slice(0, 60) || 'Bank Institution',
      accountType: acc.accountType || 'checking',
      lastFour: acc.lastFour.replace(/\D/g, '').slice(-4),
      color: '#334155',
    };
    await commitLedgerState({
      ...ledgerState,
      accounts: [...ledgerState.accounts, newAcc],
    });
  };

  const handleDeleteStatement = async (id: string) => {
    if (!ledgerState) return;
    await commitLedgerState({
      ...ledgerState,
      statements: ledgerState.statements.filter((s) => s.id !== id),
      transactions: ledgerState.transactions.filter((t) => t.statementId !== id),
    });
  };

  const handleReassignStatementAccount = async (stmtId: string, accId: string) => {
    if (!ledgerState) return;
    await commitLedgerState({
      ...ledgerState,
      statements: ledgerState.statements.map((s) =>
        s.id === stmtId ? { ...s, accountId: accId } : s
      ),
      transactions: ledgerState.transactions.map((t) =>
        t.statementId === stmtId ? { ...t, accountId: accId } : t
      ),
    });
  };

  const handleUpdateInsightStatus = async (
    id: string,
    status: 'open' | 'saved' | 'dismissed'
  ) => {
    if (!ledgerState) return;
    await commitLedgerState({
      ...ledgerState,
      aiInsights: ledgerState.aiInsights.map((i) =>
        i.id === id ? { ...i, status } : i
      ),
    });
  };

  const handleResetLedger = async () => {
    if (!ledgerState) return;
    const now = new Date().toISOString();
    markExplicitLedgerReset(now);
    const clearedState: LedgerState = {
      ...ledgerState,
      updatedAt: now,
      statements: [],
      transactions: [],
      aiInsights: [],
      lastAiAuditAt: null,
    };
    setLedgerState(clearedState);
    await saveLocalLedgerState(clearedState);
    setLastLocalSavedAt(now);
  };

  const scrollToUploadPanel = useCallback(() => {
    setActiveTab('overview');
    setTimeout(() => {
      uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, []);

  const state = data?.state;
  const forecast = data?.forecast;
  const deterministicInsights = data?.deterministicInsights ?? [];
  const hasData = state ? hasUserLedgerData(state) : false;

  const totalSavingsAnnual = useMemo(() => {
    if (!state) return 0;
    const activeAi = state.aiInsights.filter((i) => i.status !== 'dismissed');
    const source = activeAi.length > 0 ? activeAi : deterministicInsights;
    return source.reduce((s, i) => s + i.annualImpact, 0);
  }, [state, deterministicInsights]);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'overview',
      label: 'Spending Overview',
      icon: <PieChart className="w-4 h-4" />,
    },
    {
      id: 'expenses',
      label: 'Monthly Expenses',
      icon: <ListTree className="w-4 h-4" />,
    },
    {
      id: 'forecast',
      label: 'Monthly Forecast',
      icon: <BarChart3 className="w-4 h-4" />,
    },
    {
      id: 'ledger',
      label: 'Transactions & Rules',
      icon: <FileSpreadsheet className="w-4 h-4" />,
    },
    {
      id: 'insights',
      label: 'Savings Insights',
      icon: <PiggyBank className="w-4 h-4" />,
    },
  ];

  const activeTitle =
    navItems.find((n) => n.id === activeTab)?.label ?? 'Spending Overview';

  return (
    <div className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-r border-slate-200 bg-white">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-lg font-display font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Huxfer
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 text-teal-800 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {state && (
          <div className="p-4 border-t border-slate-200 space-y-3">
            <LocalBackupPanel
              compact
              prefs={backupPrefs}
              hasData={hasData}
              lastLocalSavedAt={lastLocalSavedAt}
              isSavingLocally={isSavingLocally}
              onSaveAllLocally={handleSaveAllLocally}
              onToggleAutoMonthly={handleToggleAutoMonthly}
              onSaveBackupNow={handleSaveBackupNow}
              onRestoreBackupFile={handleRestoreBackupFile}
            />

            <div className="text-xs text-slate-500 space-y-1">
              <div className="flex justify-between">
                <span>Accounts</span>
                <span className="font-mono text-slate-800">{state.accounts.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Statements</span>
                <span className="font-mono text-slate-800">{state.statements.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Transactions</span>
                <span className="font-mono text-slate-800">{state.transactions.length}</span>
              </div>
            </div>

            {state.statements.length > 0 && (
              <div>
                {!confirmReset ? (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Clear Ledger Data
                  </button>
                ) : (
                  <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 space-y-2">
                    <p className="text-xs text-red-900 font-medium">
                      Remove all statements and transactions?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await handleResetLedger();
                          setConfirmReset(false);
                        }}
                        className="px-2.5 py-1 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmReset(false)}
                        className="px-2.5 py-1 text-xs text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-64 bg-white h-full border-r border-slate-200 flex flex-col overflow-y-auto">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
              <span className="text-lg font-display font-bold text-slate-900">
                Huxfer
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-1">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg ${
                      active
                        ? 'bg-teal-50 text-teal-800 font-semibold'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            {state && (
              <div className="p-4 border-t border-slate-200">
                <LocalBackupPanel
                  compact
                  prefs={backupPrefs}
                  hasData={hasData}
                  lastLocalSavedAt={lastLocalSavedAt}
                  isSavingLocally={isSavingLocally}
                  onSaveAllLocally={handleSaveAllLocally}
                  onToggleAutoMonthly={handleToggleAutoMonthly}
                  onSaveBackupNow={handleSaveBackupNow}
                  onRestoreBackupFile={async (file) => {
                    await handleRestoreBackupFile(file);
                    setMobileMenuOpen(false);
                  }}
                />
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-16 w-full min-w-0 bg-white border-b border-slate-200 px-3 sm:px-8 py-2 flex items-center justify-between gap-2 sm:gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">Huxfer</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {activeTitle}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              disabled={!state || isSavingLocally}
              onClick={() => void handleSaveAllLocally()}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 border ${
                justSavedLocally
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
              } disabled:opacity-50`}
            >
              {justSavedLocally ? (
                <Check className="w-3.5 h-3.5 text-emerald-700" />
              ) : (
                <Save className="w-3.5 h-3.5 text-teal-700" />
              )}
              <span className="hidden sm:inline">
                {isSavingLocally
                  ? 'Saving...'
                  : justSavedLocally
                    ? 'Saved Locally'
                    : 'Save Locally'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <HardDrive className="w-3.5 h-3.5 text-teal-700" />
              <span className="hidden sm:inline">Backup</span>
            </button>
            <button
              type="button"
              onClick={scrollToUploadPanel}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Upload PDFs</span><span className="sm:hidden">PDFs</span>
            </button>
          </div>
        </header>

        {/* Mobile Quick Tab Strip */}
        <nav
          aria-label="Mobile sections"
          className="lg:hidden w-full min-w-0 bg-white border-b border-slate-200 px-2 py-2 flex flex-wrap items-center gap-1.5 shrink-0"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-teal-50 text-teal-800 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <main className="flex-1 min-w-0 w-full max-w-[1280px] px-3 py-4 sm:p-8 mx-auto space-y-4 sm:space-y-6">
          {backupNotice && (
            <div
              className={`p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs border ${
                backupNotice.isError
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              <span>{backupNotice.message}</span>
              <div className="flex items-center gap-3 shrink-0">
                {backupNotice.canRedownload && hasData && (
                  <button
                    type="button"
                    onClick={handleSaveBackupNow}
                    className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:underline"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download again
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBackupNotice(null)}
                  className={`font-semibold hover:underline ${
                    backupNotice.isError ? 'text-red-700' : 'text-emerald-800'
                  }`}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="space-y-4">
              <div className="h-32 bg-white border border-slate-200 rounded-xl animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : loadError ? (
            <div className="p-6 bg-white border border-red-200 rounded-xl text-sm text-red-900">
              <p className="font-semibold">Unable to load ledger</p>
              <p className="mt-1 text-red-700">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchLedger()}
                className="mt-3 px-4 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-md"
              >
                Retry
              </button>
            </div>
          ) : (
            state &&
            forecast && (
              <>
                {activeTab === 'overview' && (
                  <div className="space-y-6">
                    <MonthlySpendingPieSection
                      transactions={state.transactions}
                      accounts={state.accounts}
                      categories={state.categories}
                      currency={state.currency}
                      selectedAccountId={selectedAccountId}
                      onSelectAccountId={(id) => setSelectedAccountId(id)}
                      onOpenMonthlyExpenses={(ym) => {
                        setRequestedExpenseMonth(ym);
                        const mNum = Number(ym.slice(5, 7));
                        if (mNum >= 1 && mNum <= 12) setTargetMonth(mNum);
                        setActiveTab('expenses');
                      }}
                      onScrollToUpload={scrollToUploadPanel}
                    />

                    {/* 4-Column KPI Summary Strip */}
                    <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Monthly Avg Outflow
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount > 0
                            ? formatWholeCurrency(
                                forecast.annualAverageMonthlySpend,
                                state.currency
                              )
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          Across {state.accounts.length} accounts
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Expected {forecast.targetMonthName} Spend
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount > 0
                            ? formatWholeCurrency(
                                forecast.expectedTotalSpend,
                                state.currency
                              )
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          {forecast.monthsUploadedCount > 0
                            ? `${formatWholeCurrency(
                                forecast.recurringTotal,
                                state.currency
                              )} fixed recurring`
                            : 'Awaiting first statement'}
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Potential Annual Savings
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-emerald-700 tabular-nums">
                          {totalSavingsAnnual > 0
                            ? formatWholeCurrency(totalSavingsAnnual, state.currency)
                            : '—'}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => setActiveTab('insights')}
                            className="text-teal-700 hover:underline font-medium"
                          >
                            View savings opportunities →
                          </button>
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-5">
                        <div className="text-xs font-medium text-slate-500">
                          Year Cycle Progress
                        </div>
                        <div className="mt-2 text-2xl font-mono font-bold text-slate-900 tabular-nums">
                          {forecast.monthsUploadedCount} / 12 mo
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => setActiveTab('expenses')}
                            className="text-teal-700 hover:underline font-medium"
                          >
                            View monthly expenses →
                          </button>
                        </div>
                      </div>
                    </section>

                    <div ref={uploadSectionRef}>
                      <UploadStatementsPanel
                        accounts={state.accounts}
                        isUploading={isUploading}
                        uploadProgress={uploadProgress}
                        uploadError={uploadError}
                        uploadSuccess={uploadSuccess}
                        onDismissMessages={() => {
                          setUploadError(null);
                          setUploadSuccess(null);
                        }}
                        onUploadFiles={handleUploadFiles}
                      />
                    </div>

                    <AccountsCoverageSection
                      accounts={state.accounts}
                      statements={state.statements}
                      transactions={state.transactions}
                      categories={state.categories}
                      calendarProfile={forecast.calendarProfile}
                      currency={state.currency}
                      onUpdateAccount={handleUpdateAccount}
                      onAddAccount={handleAddAccount}
                      onDeleteStatement={handleDeleteStatement}
                      onReassignStatementAccount={handleReassignStatementAccount}
                      onSelectMonthForForecast={(mIdx) => {
                        setTargetMonth(mIdx);
                        setActiveTab('forecast');
                      }}
                      onSelectMonthForExpenses={(ym) => {
                        setRequestedExpenseMonth(ym);
                        const mNum = Number(ym.slice(5, 7));
                        if (mNum >= 1 && mNum <= 12) setTargetMonth(mNum);
                        setActiveTab('expenses');
                      }}
                    />
                  </div>
                )}

                {activeTab === 'expenses' && (
                  <MonthlyExpensesView
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    currency={state.currency}
                    selectedAccountId={selectedAccountId}
                    includeTransfers={includeTransfers}
                    isRecategorizing={isRecategorizing}
                    recategorizeError={recategorizeError}
                    requestedMonth={requestedExpenseMonth}
                    onSelectAccountId={(id) => setSelectedAccountId(id)}
                    onToggleTransfers={(val) => setIncludeTransfers(val)}
                    onUpdateTransactionCategory={handleUpdateTransactionCategory}
                    onSplitTransaction={(tx) => setSplitTargetTx(tx)}
                    onAddCategory={handleAddCategory}
                    onRecategorize={handleRecategorize}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}

                {activeTab === 'forecast' && (
                  <ForecastView
                    forecast={forecast}
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    targetMonthIndex={targetMonth}
                    selectedAccountId={selectedAccountId}
                    includeTransfers={includeTransfers}
                    onChangeTargetMonth={(m) => setTargetMonth(m)}
                    onChangeAccountId={(id) => setSelectedAccountId(id)}
                    onToggleTransfers={(val) => setIncludeTransfers(val)}
                    onUpdateTransactionCategory={handleUpdateTransactionCategory}
                    onSplitTransaction={(tx) => setSplitTargetTx(tx)}
                    onAddCategory={handleAddCategory}
                    onOpenMonthlyExpenses={() => setActiveTab('expenses')}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}

                {activeTab === 'ledger' && (
                  <TransactionsLedgerView
                    transactions={state.transactions}
                    accounts={state.accounts}
                    categories={state.categories}
                    merchantRules={state.merchantRules}
                    currency={state.currency}
                    selectedAccountId={selectedAccountId}
                    onSelectAccountId={(id) => setSelectedAccountId(id)}
                    onUpdateTransactionCategory={handleUpdateTransactionCategory}
                    onSplitTransaction={(tx) => setSplitTargetTx(tx)}
                    onAddCategory={handleAddCategory}
                    onUpdateCategoryBudget={handleUpdateCategoryBudget}
                    onAddRule={handleAddRule}
                    onUpdateRule={handleUpdateRule}
                    onDeleteRule={handleDeleteRule}
                  />
                )}

                {activeTab === 'insights' && (
                  <SavingsInsightsView
                    aiInsights={state.aiInsights}
                    deterministicInsights={deterministicInsights}
                    accounts={state.accounts}
                    selectedAccountId={selectedAccountId}
                    currency={state.currency}
                    hasTransactions={state.transactions.length > 0}
                    lastAiAuditAt={state.lastAiAuditAt}
                    isAuditing={isAuditing}
                    auditError={auditError}
                    onChangeAccountId={(id) => setSelectedAccountId(id)}
                    onRunAiAudit={handleRunAiAudit}
                    onUpdateInsightStatus={handleUpdateInsightStatus}
                    onGoToUpload={() => setActiveTab('overview')}
                  />
                )}
              </>
            )
          )}
        </main>
      </div>

      {state && (
        <BackupModal
          open={backupModalOpen}
          prefs={backupPrefs}
          hasData={hasData}
          lastLocalSavedAt={lastLocalSavedAt}
          isSavingLocally={isSavingLocally}
          stats={{
            accounts: state.accounts.length,
            statements: state.statements.length,
            transactions: state.transactions.length,
            categories: state.categories.length,
            rules: state.merchantRules.length,
          }}
          onClose={() => setBackupModalOpen(false)}
          onSaveAllLocally={handleSaveAllLocally}
          onToggleAutoMonthly={handleToggleAutoMonthly}
          onSaveBackupNow={handleSaveBackupNow}
          onRestoreBackupFile={handleRestoreBackupFile}
        />
      )}

      {state && (
        <SplitTransactionModal
          tx={splitTargetTx}
          allTransactions={state.transactions}
          categories={state.categories}
          accounts={state.accounts}
          currency={state.currency}
          onClose={() => setSplitTargetTx(null)}
          onAddCategory={handleAddCategory}
          onConfirmSplit={handleConfirmSplit}
          onMergeSplit={handleMergeSplit}
        />
      )}
    </div>
  );
}
