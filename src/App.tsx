import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Cloud,
  FileSpreadsheet,
  LayoutDashboard,
  ListTree,
  LogIn,
  LogOut,
  Menu,
  PiggyBank,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signInWithCredential, signInWithPopup, signOut, GoogleAuthProvider, type User } from 'firebase/auth';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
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
import { auth, googleProvider } from './firebase';
import {
  createAccountInFirestore,
  createCategoryInFirestore,
  deleteRuleFromFirestore,
  deleteStatementFromFirestore,
  loadOrSeedUserLedger,
  persistTransactionAndRuleChangesInFirestore,
  reassignStatementInFirestore,
  replaceAiInsightsInFirestore,
  resetLedgerInFirestore,
  saveUploadedStatementsToFirestore,
  updateAccountInFirestore,
  updateCategoryBudgetInFirestore,
  updateInsightStatusInFirestore,
} from './services/firebaseLedger';
import {
  buildDeterministicInsights,
  buildForecastReport,
  normalizeMerchantKey,
} from '../server/analytics';
import { cleanMerchantName, recomputeStatementTotals } from './utils/ledgerDefaults';
import { UploadStatementsPanel } from './components/UploadStatementsPanel';
import { AccountsCoverageSection } from './components/AccountsCoverageSection';
import { MonthlyExpensesView } from './components/MonthlyExpensesView';
import { TransactionsLedgerView } from './components/TransactionsLedgerView';
import { ForecastView } from './components/ForecastView';
import { SavingsInsightsView } from './components/SavingsInsightsView';
import { formatWholeCurrency } from './utils/format';

type NavTab = 'overview' | 'expenses' | 'forecast' | 'ledger' | 'insights';

export default function App() {
  const defaultNextMonth = ((new Date().getMonth() + 1) % 12) + 1;

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [targetMonth, setTargetMonth] = useState<number>(defaultNextMonth);
  const [requestedExpenseMonth, setRequestedExpenseMonth] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | 'all'>('all');
  const [includeTransfers, setIncludeTransfers] = useState<boolean>(false);

  const [authReady, setAuthReady] = useState<boolean>(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);

  const [cloudState, setCloudState] = useState<LedgerState | null>(null);
  const [localData, setLocalData] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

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

  const safeReadJson = async <T,>(res: Response): Promise<T> => {
    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(
        res.status === 504 || res.status === 502 || res.status === 503
          ? 'The server took too long to respond. Please try again in a few seconds.'
          : `Unexpected server response (HTTP ${res.status}). Please retry.`
      );
    }
    if (!res.ok) {
      const errMsg =
        typeof parsed?.error === 'string' && parsed.error
          ? parsed.error
          : `Request failed (HTTP ${res.status}).`;
      throw new Error(errMsg);
    }
    return parsed as T;
  };

  const querySuffix = useCallback(
    (month = targetMonth, accId = selectedAccountId, transfers = includeTransfers) => {
      const params = new URLSearchParams({
        targetMonth: String(month),
        accountId: accId,
        includeTransfers: String(transfers),
      });
      return `?${params.toString()}`;
    },
    [targetMonth, selectedAccountId, includeTransfers]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const firebaseUid = firebaseUser?.uid ?? null;

  const fetchLedger = useCallback(
    async (month = targetMonth, accId = selectedAccountId, transfers = includeTransfers) => {
      if (!authReady) return;
      setLoading(true);
      setLoadError(null);
      try {
        if (firebaseUid) {
          let localSeed: LedgerState | null = null;
          try {
            const localRes = await fetch(`/api/ledger${querySuffix(month, accId, transfers)}`);
            if (localRes.ok) {
              const localJson = (await localRes.json()) as LedgerResponse;
              localSeed = localJson.state;
            }
          } catch {
            localSeed = null;
          }
          const { state: fsState, importedLocalCount } = await loadOrSeedUserLedger(
            firebaseUid,
            localSeed
          );
          setCloudState(fsState);
          if (importedLocalCount > 0) {
            setCloudNotice(
              `Imported ${importedLocalCount} existing ${importedLocalCount === 1 ? 'transaction' : 'transactions'} into your Firebase database.`
            );
          }
        } else {
          setCloudState(null);
          const res = await fetch(`/api/ledger${querySuffix(month, accId, transfers)}`);
          const json = await safeReadJson<LedgerResponse>(res);
          setLocalData(json);
        }
      } catch (err) {
        setLoadError(formatClientError(err, 'Unable to load ledger.'));
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [authReady, firebaseUid]
  );

  useEffect(() => {
    void fetchLedger();
  }, [fetchLedger]);

  useEffect(() => {
    if (!authReady || firebaseUid) return;
    void (async () => {
      try {
        const res = await fetch(`/api/ledger${querySuffix(targetMonth, selectedAccountId, includeTransfers)}`);
        const json = await safeReadJson<LedgerResponse>(res);
        setLocalData(json);
      } catch (err) {
        setLoadError(formatClientError(err, 'Unable to load ledger.'));
      }
    })();
  }, [authReady, firebaseUid, targetMonth, selectedAccountId, includeTransfers, querySuffix]);

  const data: LedgerResponse | null = useMemo(() => {
    if (firebaseUser && cloudState) {
      return {
        state: cloudState,
        forecast: buildForecastReport(
          cloudState,
          targetMonth,
          includeTransfers,
          selectedAccountId
        ),
        deterministicInsights: buildDeterministicInsights(
          cloudState,
          includeTransfers,
          selectedAccountId
        ),
      };
    }
    return localData;
  }, [firebaseUser, cloudState, localData, targetMonth, includeTransfers, selectedAccountId]);

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      if (Capacitor.isNativePlatform()) {
        const nativeResult = await FirebaseAuthentication.signInWithGoogle({
          skipNativeAuth: true,
        });
        const credential = GoogleAuthProvider.credential(
          nativeResult.credential?.idToken
        );
        await signInWithCredential(auth, credential);
      } else {
        await signInWithPopup(auth, googleProvider);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        setAuthError(null);
      } else {
        setAuthError(
          formatClientError(
            err,
            'Google sign-in could not complete. Please allow popups and try again.'
          )
        );
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    setCloudNotice(null);
    if (Capacitor.isNativePlatform()) {
      await FirebaseAuthentication.signOut();
    }
    await signOut(auth);
  };

  const handleUploadFiles = async (
    items: Array<{ file: File; accountId: string }>,
    overrideMonth?: string,
    parserMode: 'auto' | 'local' = 'auto'
  ): Promise<boolean> => {
    setIsUploading(true);
    setUploadProgress(
      parserMode === 'local'
        ? `Parsing ${items.length} PDF ${items.length === 1 ? 'statement' : 'statements'} locally...`
        : `Uploading ${items.length} PDF ${items.length === 1 ? 'statement' : 'statements'}...`
    );
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const buildFormData = () => {
        const formData = new FormData();
        const fileAccountIds: string[] = [];
        for (const item of items) {
          formData.append('files', item.file);
          fileAccountIds.push(item.accountId);
        }
        formData.append('fileAccountIds', JSON.stringify(fileAccountIds));
        formData.append('parserMode', parserMode);
        if (overrideMonth) {
          formData.append('statementMonth', overrideMonth);
        }
        if (firebaseUser && cloudState) {
          formData.append('stateless', 'true');
          formData.append('clientContext', JSON.stringify(cloudState));
        }
        return formData;
      };

      type UploadStartResponse = {
        jobId?: string;
        status?: string;
        totalFiles?: number;
        currentFile?: string;
        state?: LedgerResponse['state'];
        forecast?: LedgerResponse['forecast'];
        deterministicInsights?: LedgerResponse['deterministicInsights'];
        importedTransactionsCount?: number;
        skippedDuplicatesCount?: number;
        uploadedStatements?: BankStatement[];
        importedTransactions?: Transaction[];
        updatedAccounts?: BankAccount[];
        parserNotices?: string[];
      };

      let startRes: Response | null = null;
      let lastStartErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) {
            setUploadProgress('Reconnecting to server...');
            await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
            await fetch('/api/health').catch(() => null);
          }
          startRes = await fetch(`/api/statements/upload${querySuffix()}`, {
            method: 'POST',
            body: buildFormData(),
          });
          if (startRes.status === 502 || startRes.status === 503 || startRes.status === 504) {
            lastStartErr = new Error(
              'The server is waking up or busy. Retrying upload...'
            );
            continue;
          }
          break;
        } catch (err) {
          lastStartErr = err;
          if (!isNetworkError(err)) throw err;
        }
      }

      if (!startRes) {
        throw lastStartErr ?? new Error('Unable to upload PDF statement.');
      }

      const startJson = await safeReadJson<UploadStartResponse>(startRes);

      let finalPayload = startJson;

      if (startJson.jobId && startJson.status !== 'completed') {
        const deadline = Date.now() + 210_000;
        let consecutivePollFailures = 0;
        let pollAttempt = 0;

        while (Date.now() < deadline) {
          const pollDelayMs = pollAttempt < 3 ? 350 : 900;
          pollAttempt += 1;
          await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
          try {
            const pollRes = await fetch(
              `/api/statements/jobs/${encodeURIComponent(startJson.jobId)}${querySuffix()}`
            );

            if (pollRes.status === 404) {
              throw new Error(
                'The server restarted while processing your PDF. Your file is still queued—please tap Analyze again.'
              );
            }
            if (
              pollRes.status === 502 ||
              pollRes.status === 503 ||
              pollRes.status === 504
            ) {
              consecutivePollFailures += 1;
              if (consecutivePollFailures >= 6) {
                throw new Error(
                  'Lost connection while parsing statement. Please try again.'
                );
              }
              continue;
            }

            const pollJson = await safeReadJson<
              UploadStartResponse & {
                processedFiles?: number;
                statusMessage?: string;
                error?: string;
              }
            >(pollRes);
            consecutivePollFailures = 0;

            if (pollJson.status === 'failed') {
              throw new Error(pollJson.error || 'Failed to process PDF statement.');
            }
            if (pollJson.status === 'completed') {
              finalPayload = pollJson;
              break;
            }
            const doneCount = pollJson.processedFiles ?? 0;
            const total = pollJson.totalFiles ?? items.length;
            setUploadProgress(
              pollJson.statusMessage ||
                `Parsing ${pollJson.currentFile || 'statement'} (${Math.min(doneCount + 1, total)}/${total})...`
            );
          } catch (pollErr) {
            if (isNetworkError(pollErr)) {
              consecutivePollFailures += 1;
              if (consecutivePollFailures < 6) {
                await new Promise((resolve) =>
                  setTimeout(resolve, 1000 * consecutivePollFailures)
                );
                continue;
              }
            }
            throw pollErr;
          }
        }

        if (finalPayload.status !== 'completed') {
          throw new Error('Statement processing timed out. Please try again.');
        }
      }

      if (firebaseUser && cloudState) {
        const newStatements = Array.isArray(finalPayload.uploadedStatements)
          ? finalPayload.uploadedStatements
          : [];
        const newTransactions = Array.isArray(finalPayload.importedTransactions)
          ? finalPayload.importedTransactions
          : [];
        const updatedAccounts = Array.isArray(finalPayload.updatedAccounts)
          ? finalPayload.updatedAccounts
          : [];
        const nextCurrency =
          finalPayload.state?.currency && finalPayload.state.currency !== cloudState.currency
            ? finalPayload.state.currency
            : cloudState.currency;

        if (newStatements.length > 0 || newTransactions.length > 0) {
          setUploadProgress('Saving statements to Firebase...');
          await saveUploadedStatementsToFirestore(firebaseUser.uid, {
            newStatements,
            newTransactions,
            nextCurrency,
            previousCurrency: cloudState.currency,
          });
        }
        for (const acc of updatedAccounts) {
          await updateAccountInFirestore(firebaseUser.uid, acc);
        }

        if (finalPayload.state) {
          setCloudState(finalPayload.state);
        } else {
          setCloudState((prev) => {
            if (!prev) return prev;
            const accMap = new Map(prev.accounts.map((a) => [a.id, a]));
            for (const acc of updatedAccounts) accMap.set(acc.id, acc);
            return {
              ...prev,
              currency: nextCurrency,
              accounts: Array.from(accMap.values()),
              statements: [...newStatements, ...prev.statements].sort((a, b) =>
                b.statementMonth.localeCompare(a.statementMonth)
              ),
              transactions: [...newTransactions, ...prev.transactions].sort((a, b) =>
                b.date.localeCompare(a.date)
              ),
            };
          });
        }
      } else if (finalPayload.state && finalPayload.forecast) {
        setLocalData({
          state: finalPayload.state,
          forecast: finalPayload.forecast,
          deterministicInsights: finalPayload.deterministicInsights ?? [],
        });
      } else {
        await fetchLedger();
      }

      const count = Number(finalPayload.importedTransactionsCount) || 0;
      const skipped = Number(finalPayload.skippedDuplicatesCount) || 0;
      const stmtCount = Array.isArray(finalPayload.uploadedStatements)
        ? finalPayload.uploadedStatements.length
        : items.length;
      const notices = Array.isArray(finalPayload.parserNotices)
        ? finalPayload.parserNotices.filter(Boolean)
        : [];
      const noticeText = notices.length > 0 ? ` (${notices[0]})` : '';
      if (count === 0 && skipped > 0) {
        setUploadSuccess(
          `No new transactions added — all ${skipped} ${skipped === 1 ? 'entry was' : 'entries were'} already imported from an earlier upload.`
        );
      } else if (skipped > 0) {
        setUploadSuccess(
          `Processed ${stmtCount} PDF ${stmtCount === 1 ? 'statement' : 'statements'}: added ${count} new transactions and skipped ${skipped} previously imported ${skipped === 1 ? 'entry' : 'entries'}.`
        );
      } else {
        setUploadSuccess(
          `Processed ${stmtCount} PDF ${stmtCount === 1 ? 'statement' : 'statements'} and categorized ${count} transactions.${noticeText}`
        );
      }
      return true;
    } catch (err) {
      setUploadError(formatClientError(err, 'Failed to process PDF statement.'));
      return false;
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const mutateLedger = async (url: string, options: RequestInit) => {
    const res = await fetch(`${url}${querySuffix()}`, options);
    const json = await safeReadJson<LedgerResponse>(res);
    setLocalData(json);
  };

  const handleRunAiAudit = async () => {
    setIsAuditing(true);
    setAuditError(null);
    try {
      if (firebaseUser && cloudState) {
        const res = await fetch(`/api/insights/analyze${querySuffix()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state: cloudState }),
        });
        const json = await safeReadJson<{
          newAiInsights: SavingsInsight[];
          lastAiAuditAt: string;
        }>(res);
        const oldIds = cloudState.aiInsights.map((i) => i.id);
        await replaceAiInsightsInFirestore(
          firebaseUser.uid,
          oldIds,
          json.newAiInsights,
          json.lastAiAuditAt
        );
        setCloudState((prev) =>
          prev
            ? {
                ...prev,
                aiInsights: json.newAiInsights,
                lastAiAuditAt: json.lastAiAuditAt,
              }
            : prev
        );
      } else {
        await mutateLedger('/api/insights/analyze', { method: 'POST' });
      }
    } catch (err) {
      setAuditError(
        formatClientError(err, 'Savings audit failed.')
      );
    } finally {
      setIsAuditing(false);
    }
  };

  const handleRecategorize = async () => {
    setIsRecategorizing(true);
    setRecategorizeError(null);
    try {
      if (firebaseUser && cloudState) {
        const res = await fetch(`/api/transactions/recategorize${querySuffix()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state: cloudState }),
        });
        const json = await safeReadJson<
          LedgerResponse & { updatedTransactions?: Transaction[] }
        >(res);
        const changedTx = json.updatedTransactions ?? [];
        const prevStmtTotals = new Map(
          cloudState.statements.map((s) => [s.id, `${s.totalOutflow}|${s.totalInflow}`])
        );
        const changedStmts = json.state.statements.filter(
          (s) => prevStmtTotals.get(s.id) !== `${s.totalOutflow}|${s.totalInflow}`
        );
        if (changedTx.length > 0 || changedStmts.length > 0) {
          await persistTransactionAndRuleChangesInFirestore(firebaseUser.uid, {
            updatedTransactions: changedTx,
            createdRules: [],
            updatedRules: [],
            deletedRuleIds: [],
            updatedStatements: changedStmts,
          });
        }
        setCloudState(json.state);
      } else {
        await mutateLedger('/api/transactions/recategorize', { method: 'POST' });
      }
    } catch (err) {
      setRecategorizeError(
        formatClientError(err, 'Unable to re-classify transactions.')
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
    if (firebaseUser && cloudState) {
      const targetTx = cloudState.transactions.find((t) => t.id === txId);
      if (!targetTx) return;
      const validCat = cloudState.categories.find((c) => c.name === category.trim());
      if (!validCat) return;

      const nextTransactions = cloudState.transactions.map((t) => ({ ...t }));
      const nextRules = cloudState.merchantRules.map((r) => ({ ...r }));
      const nextStatements = cloudState.statements.map((s) => ({ ...s }));
      const prevStmtTotals = new Map(
        nextStatements.map((s) => [s.id, `${s.totalOutflow}|${s.totalInflow}`])
      );

      const updatedTxIds = new Set<string>();
      const createdRules: MerchantRule[] = [];
      const updatedRules: MerchantRule[] = [];
      const deletedRuleIds: string[] = [];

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
            deletedRuleIds.push(r.id);
            nextRules.splice(i, 1);
          }
        }
      }

      const mainTx = nextTransactions.find((t) => t.id === txId);
      if (mainTx) {
        mainTx.category = validCat.name;
        mainTx.confidence = 1;
        mainTx.classificationSource = 'user_override';
        updatedTxIds.add(mainTx.id);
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
          updatedRules.push(existingRule);
        } else {
          const newRule: MerchantRule = {
            id: `rule_${crypto.randomUUID()}`,
            pattern: derivedPattern,
            category: validCat.name,
            updatedAt: new Date().toISOString(),
            hitCount: 1,
          };
          nextRules.unshift(newRule);
          createdRules.push(newRule);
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
              updatedTxIds.add(tx.id);
            }
          }
        }
      }

      const nextState: LedgerState = {
        ...cloudState,
        transactions: nextTransactions,
        merchantRules: nextRules,
        statements: nextStatements,
      };
      recomputeStatementTotals(nextState);
      const changedStatements = nextStatements.filter(
        (s) => prevStmtTotals.get(s.id) !== `${s.totalOutflow}|${s.totalInflow}`
      );
      const updatedTransactions = nextTransactions.filter((t) => updatedTxIds.has(t.id));

      await persistTransactionAndRuleChangesInFirestore(firebaseUser.uid, {
        updatedTransactions,
        createdRules,
        updatedRules,
        deletedRuleIds,
        updatedStatements: changedStatements,
      });
      setCloudState(nextState);
    } else {
      await mutateLedger(`/api/transactions/${txId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          createRule,
          applyToMatching,
          removeRule,
        }),
      });
    }
  };

  const handleAddCategory = async (cat: {
    name: string;
    kind: CategoryKind;
    monthlyBudget: number | null;
    description: string;
  }) => {
    if (firebaseUser && cloudState) {
      const cleanName = cat.name.trim().slice(0, 48);
      if (!cleanName) throw new Error('Category name is required.');
      if (
        cloudState.categories.some(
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
      await createCategoryInFirestore(firebaseUser.uid, newCat);
      setCloudState((prev) =>
        prev ? { ...prev, categories: [...prev.categories, newCat] } : prev
      );
    } else {
      await mutateLedger('/api/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cat),
      });
    }
  };

  const handleUpdateCategoryBudget = async (id: string, monthlyBudget: number | null) => {
    if (firebaseUser && cloudState) {
      await updateCategoryBudgetInFirestore(firebaseUser.uid, id, monthlyBudget);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              categories: prev.categories.map((c) =>
                c.id === id ? { ...c, monthlyBudget } : c
              ),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/categories/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monthlyBudget }),
      });
    }
  };

  const handleAddRule = async (rule: {
    pattern: string;
    category: string;
    applyToExisting?: boolean;
  }) => {
    if (firebaseUser && cloudState) {
      const rawPattern = rule.pattern.trim().slice(0, 80);
      const normPattern = normalizeMerchantKey(rawPattern);
      if (rawPattern.length < 2 || normPattern.length < 2) {
        throw new Error('Please enter a company name or keyword (at least 2 characters).');
      }
      const validCat = cloudState.categories.find((c) => c.name === rule.category.trim());
      if (!validCat) throw new Error('Selected category does not exist.');

      const nextRules = cloudState.merchantRules.map((r) => ({ ...r }));
      const nextTransactions = cloudState.transactions.map((t) => ({ ...t }));
      const nextStatements = cloudState.statements.map((s) => ({ ...s }));
      const prevStmtTotals = new Map(
        nextStatements.map((s) => [s.id, `${s.totalOutflow}|${s.totalInflow}`])
      );

      const createdRules: MerchantRule[] = [];
      const updatedRules: MerchantRule[] = [];
      const updatedTxIds = new Set<string>();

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
        updatedRules.push(existingRule);
      } else {
        const created: MerchantRule = {
          id: `rule_${crypto.randomUUID()}`,
          pattern: rawPattern,
          category: validCat.name,
          updatedAt: new Date().toISOString(),
          hitCount: 1,
        };
        nextRules.unshift(created);
        createdRules.push(created);
      }

      if (rule.applyToExisting !== false) {
        for (const tx of nextTransactions) {
          const rawHay = `${tx.merchant} ${tx.rawDescription}`.toLowerCase();
          const normHay = normalizeMerchantKey(`${tx.merchant} ${tx.rawDescription}`);
          if (rawHay.includes(rawPattern.toLowerCase()) || normHay.includes(normPattern)) {
            tx.category = validCat.name;
            tx.confidence = 1;
            tx.classificationSource = 'learned_rule';
            updatedTxIds.add(tx.id);
          }
        }
      }

      const nextState: LedgerState = {
        ...cloudState,
        merchantRules: nextRules,
        transactions: nextTransactions,
        statements: nextStatements,
      };
      recomputeStatementTotals(nextState);
      const changedStatements = nextStatements.filter(
        (s) => prevStmtTotals.get(s.id) !== `${s.totalOutflow}|${s.totalInflow}`
      );
      const updatedTransactions = nextTransactions.filter((t) => updatedTxIds.has(t.id));

      await persistTransactionAndRuleChangesInFirestore(firebaseUser.uid, {
        updatedTransactions,
        createdRules,
        updatedRules,
        deletedRuleIds: [],
        updatedStatements: changedStatements,
      });
      setCloudState(nextState);
    } else {
      await mutateLedger('/api/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      });
    }
  };

  const handleUpdateRule = async (
    id: string,
    updates: { pattern?: string; category?: string; applyToExisting?: boolean }
  ) => {
    if (firebaseUser && cloudState) {
      const nextRules = cloudState.merchantRules.map((r) => ({ ...r }));
      const rule = nextRules.find((r) => r.id === id);
      if (!rule) throw new Error('Company rule not found.');

      if (typeof updates.pattern === 'string' && updates.pattern.trim().length >= 2) {
        rule.pattern = updates.pattern.trim().slice(0, 80);
      }
      if (typeof updates.category === 'string' && updates.category.trim()) {
        const validCat = cloudState.categories.find((c) => c.name === updates.category!.trim());
        if (!validCat) throw new Error('Selected category does not exist.');
        rule.category = validCat.name;
      }
      rule.updatedAt = new Date().toISOString();

      const nextTransactions = cloudState.transactions.map((t) => ({ ...t }));
      const nextStatements = cloudState.statements.map((s) => ({ ...s }));
      const prevStmtTotals = new Map(
        nextStatements.map((s) => [s.id, `${s.totalOutflow}|${s.totalInflow}`])
      );
      const updatedTxIds = new Set<string>();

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
            updatedTxIds.add(tx.id);
          }
        }
      }

      const nextState: LedgerState = {
        ...cloudState,
        merchantRules: nextRules,
        transactions: nextTransactions,
        statements: nextStatements,
      };
      recomputeStatementTotals(nextState);
      const changedStatements = nextStatements.filter(
        (s) => prevStmtTotals.get(s.id) !== `${s.totalOutflow}|${s.totalInflow}`
      );
      const updatedTransactions = nextTransactions.filter((t) => updatedTxIds.has(t.id));

      await persistTransactionAndRuleChangesInFirestore(firebaseUser.uid, {
        updatedTransactions,
        createdRules: [],
        updatedRules: [rule],
        deletedRuleIds: [],
        updatedStatements: changedStatements,
      });
      setCloudState(nextState);
    } else {
      await mutateLedger(`/api/rules/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (firebaseUser && cloudState) {
      await deleteRuleFromFirestore(firebaseUser.uid, id);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              merchantRules: prev.merchantRules.filter((r) => r.id !== id),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/rules/${id}`, {
        method: 'DELETE',
      });
    }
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
    if (firebaseUser && cloudState) {
      const existing = cloudState.accounts.find((a) => a.id === id);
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
      await updateAccountInFirestore(firebaseUser.uid, updated);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              accounts: prev.accounts.map((a) => (a.id === id ? updated : a)),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/accounts/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
    }
  };

  const handleAddAccount = async (acc: {
    name: string;
    institution: string;
    accountType: AccountType;
    lastFour: string;
  }) => {
    if (firebaseUser && cloudState) {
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
      await createAccountInFirestore(firebaseUser.uid, newAcc);
      setCloudState((prev) =>
        prev ? { ...prev, accounts: [...prev.accounts, newAcc] } : prev
      );
    } else {
      await mutateLedger('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(acc),
      });
    }
  };

  const handleDeleteStatement = async (id: string) => {
    if (firebaseUser && cloudState) {
      const txIds = cloudState.transactions
        .filter((t) => t.statementId === id)
        .map((t) => t.id);
      await deleteStatementFromFirestore(firebaseUser.uid, id, txIds);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              statements: prev.statements.filter((s) => s.id !== id),
              transactions: prev.transactions.filter((t) => t.statementId !== id),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/statements/${id}`, {
        method: 'DELETE',
      });
    }
  };

  const handleReassignStatementAccount = async (stmtId: string, accId: string) => {
    if (firebaseUser && cloudState) {
      const stmt = cloudState.statements.find((s) => s.id === stmtId);
      if (!stmt) return;
      const updatedStmt: BankStatement = { ...stmt, accountId: accId };
      const affectedTx = cloudState.transactions
        .filter((t) => t.statementId === stmtId)
        .map((t) => ({ ...t, accountId: accId }));
      await reassignStatementInFirestore(firebaseUser.uid, updatedStmt, affectedTx);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              statements: prev.statements.map((s) =>
                s.id === stmtId ? updatedStmt : s
              ),
              transactions: prev.transactions.map((t) =>
                t.statementId === stmtId ? { ...t, accountId: accId } : t
              ),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/statements/${stmtId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: accId }),
      });
    }
  };

  const handleUpdateInsightStatus = async (
    id: string,
    status: 'open' | 'saved' | 'dismissed'
  ) => {
    if (firebaseUser && cloudState) {
      await updateInsightStatusInFirestore(firebaseUser.uid, id, status);
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              aiInsights: prev.aiInsights.map((i) =>
                i.id === id ? { ...i, status } : i
              ),
            }
          : prev
      );
    } else {
      await mutateLedger(`/api/insights/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
    }
  };

  const handleResetLedger = async () => {
    if (firebaseUser && cloudState) {
      await resetLedgerInFirestore(firebaseUser.uid, {
        statementIds: cloudState.statements.map((s) => s.id),
        transactionIds: cloudState.transactions.map((t) => t.id),
        insightIds: cloudState.aiInsights.map((i) => i.id),
        ruleIdsToDelete: [],
      });
      setCloudState((prev) =>
        prev
          ? {
              ...prev,
              statements: [],
              transactions: [],
              aiInsights: [],
              lastAiAuditAt: null,
            }
          : prev
      );
    } else {
      await mutateLedger('/api/ledger/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearRules: false }),
      });
    }
  };

  const state = data?.state;
  const forecast = data?.forecast;
  const deterministicInsights = data?.deterministicInsights ?? [];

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
      label: 'Overview & Upload',
      icon: <LayoutDashboard className="w-4 h-4" />,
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
    navItems.find((n) => n.id === activeTab)?.label ?? 'Overview & Upload';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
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
            {firebaseUser ? (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                    <Cloud className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    Firebase Synced
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 hover:text-emerald-950"
                  >
                    <LogOut className="w-3 h-3" />
                    Sign out
                  </button>
                </div>
                <p className="text-[11px] text-emerald-800 truncate">
                  {firebaseUser.displayName || firebaseUser.email}
                </p>
              </div>
            ) : (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleGoogleSignIn()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-60"
              >
                <LogIn className="w-3.5 h-3.5" />
                {isSigningIn ? 'Connecting...' : 'Sign in with Google'}
              </button>
            )}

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
          <aside className="relative z-50 w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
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
            <nav className="p-4 space-y-1">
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
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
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

          <div className="flex items-center gap-2.5 shrink-0">
            {authReady && !firebaseUser && (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleGoogleSignIn()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <LogIn className="w-3.5 h-3.5" />
                {isSigningIn ? 'Signing in...' : 'Sync with Google'}
              </button>
            )}
            {authReady && firebaseUser && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg whitespace-nowrap shrink-0"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>Sign out</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload PDFs
            </button>
          </div>
        </header>

        {/* Mobile Quick Tab Strip */}
        <nav
          aria-label="Mobile sections"
          className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-1.5 overflow-x-auto shrink-0"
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

        <main className="flex-1 p-4 sm:p-8 max-w-[1280px] w-full mx-auto space-y-6">
          {authError && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between gap-3 text-xs text-red-900">
              <span>{authError}</span>
              <button
                type="button"
                onClick={() => setAuthError(null)}
                className="font-semibold text-red-700 hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {cloudNotice && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-3 text-xs text-emerald-900">
              <span>{cloudNotice}</span>
              <button
                type="button"
                onClick={() => setCloudNotice(null)}
                className="font-semibold text-emerald-800 hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {authReady && !firebaseUser && !loading && (
            <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-teal-700 shrink-0" />
                  Connect your Firebase database
                </h2>
                <p className="text-xs text-slate-600">
                  Sign in with Google to store your statements, transactions, categories, and company rules permanently in Firebase across sessions and devices.
                </p>
              </div>
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleGoogleSignIn()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <LogIn className="w-3.5 h-3.5" />
                {isSigningIn ? 'Connecting...' : 'Sign in with Google'}
              </button>
            </section>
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
                onClick={() => fetchLedger()}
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
    </div>
  );
}
