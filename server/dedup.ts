import type { BankStatement, Transaction } from '../src/types/ledger.ts';
import { cleanMerchantName } from './localPdfParser.ts';

export function normalizeDedupText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function canonicalDedupRaw(rawDesc: string): string {
  const withoutDates = String(rawDesc || '')
    .replace(/\s+value\s+date\s*:.*$/i, '')
    .replace(/\s+fecha\s+valor\s*:.*$/i, '');
  return normalizeDedupText(withoutDates);
}

function extractRefTokens(rawDesc: string): string[] {
  const matches = String(rawDesc || '')
    .toLowerCase()
    .match(/(?:\*[a-z0-9]{4,}|[a-z0-9]{8,})/g);
  return matches ? Array.from(new Set(matches)).sort() : [];
}

export function isSameTransactionDescription(
  aRaw: string,
  aMerchant: string,
  bRaw: string,
  bMerchant: string
): boolean {
  const ca = canonicalDedupRaw(aRaw);
  const cb = canonicalDedupRaw(bRaw);

  if (ca && cb) {
    if (ca === cb) return true;
    if (ca.length >= 10 && cb.length >= 10 && (ca.startsWith(cb) || cb.startsWith(ca))) {
      return true;
    }
  }

  // Fallback when comparing entries parsed by different parsers (e.g., AI vs Local)
  const refsA = extractRefTokens(aRaw);
  const refsB = extractRefTokens(bRaw);
  if (refsA.length > 0 && refsB.length > 0 && refsA.join(',') !== refsB.join(',')) {
    return false;
  }

  const merchA = normalizeDedupText(cleanMerchantName(aRaw || aMerchant));
  const merchB = normalizeDedupText(cleanMerchantName(bRaw || bMerchant));
  if (merchA.length >= 3 && merchA === merchB) {
    return true;
  }

  return false;
}

export function filterOutExistingTransactions<
  T extends {
    date: string;
    type: 'debit' | 'credit';
    amount: number;
    merchant: string;
    rawDescription: string;
  },
>(
  existingForAccount: Transaction[],
  incoming: T[]
): { unique: T[]; skippedCount: number } {
  if (existingForAccount.length === 0 || incoming.length === 0) {
    return { unique: incoming, skippedCount: 0 };
  }

  // Group existing transactions by (date, type, amountCents) and allow each existing item
  // to consume at most ONE matching incoming transaction (multiset semantics so genuine
  // same-day duplicate charges inside one PDF remain intact unless previously imported).
  // Also reconstruct split groups (splitGroupId) back to their original total amount so
  // re-uploading an overlapping statement does not re-import an unsplit duplicate.
  const poolByBucket = new Map<string, Array<{ tx: Transaction; consumed: boolean }>>();
  const splitGroups = new Map<string, Transaction[]>();

  for (const ex of existingForAccount) {
    if (ex.splitGroupId) {
      const grp = splitGroups.get(ex.splitGroupId) ?? [];
      grp.push(ex);
      splitGroups.set(ex.splitGroupId, grp);
      continue;
    }
    const key = `${ex.date}|${ex.type}|${Math.round(ex.amount * 100)}`;
    const list = poolByBucket.get(key) ?? [];
    list.push({ tx: ex, consumed: false });
    poolByBucket.set(key, list);
  }

  for (const grp of splitGroups.values()) {
    const rep = grp[0];
    const totalAmount =
      typeof rep.splitTotalAmount === 'number' && rep.splitTotalAmount > 0
        ? rep.splitTotalAmount
        : grp.reduce((s, item) => s + item.amount, 0);
    const key = `${rep.date}|${rep.type}|${Math.round(totalAmount * 100)}`;
    const list = poolByBucket.get(key) ?? [];
    list.push({
      tx: { ...rep, amount: Math.round(totalAmount * 100) / 100 },
      consumed: false,
    });
    poolByBucket.set(key, list);
  }

  const unique: T[] = [];
  let skippedCount = 0;

  for (const item of incoming) {
    const key = `${item.date}|${item.type}|${Math.round(item.amount * 100)}`;
    const candidates = poolByBucket.get(key);
    let matchedExisting: { tx: Transaction; consumed: boolean } | undefined;

    if (candidates) {
      // Pass 1: exact canonical rawDescription match first
      const itemCanon = canonicalDedupRaw(item.rawDescription);
      matchedExisting = candidates.find(
        (c) => !c.consumed && canonicalDedupRaw(c.tx.rawDescription) === itemCanon
      );
      // Pass 2: cross-parser prefix / clean merchant match
      if (!matchedExisting) {
        matchedExisting = candidates.find(
          (c) =>
            !c.consumed &&
            isSameTransactionDescription(
              c.tx.rawDescription,
              c.tx.merchant,
              item.rawDescription,
              item.merchant
            )
        );
      }
    }

    if (matchedExisting) {
      matchedExisting.consumed = true;
      skippedCount += 1;
    } else {
      unique.push(item);
    }
  }

  return { unique, skippedCount };
}

function sourcePriority(source: Transaction['classificationSource']): number {
  if (source === 'user_override') return 3;
  if (source === 'learned_rule') return 2;
  return 1;
}

export function deduplicateCrossStatementTransactions(
  transactions: Transaction[],
  statements: BankStatement[]
): { transactions: Transaction[]; statements: BankStatement[]; removedCount: number } {
  if (transactions.length <= 1 || statements.length <= 1) {
    return { transactions, statements, removedCount: 0 };
  }

  // Group transactions by (accountId, date, type, amountCents) and cluster matching descriptions.
  // For any cluster that spans multiple statements, keep at most maxCountInAnySingleStatement
  // copies so legitimate duplicate rows inside a single statement are never removed, while
  // overlapping re-uploads across multiple statements are cleanly collapsed.
  const buckets = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const bucketKey = `${tx.accountId}|${tx.date}|${tx.type}|${Math.round(tx.amount * 100)}`;
    const list = buckets.get(bucketKey) ?? [];
    list.push(tx);
    buckets.set(bucketKey, list);
  }

  const dropIds = new Set<string>();
  const stmtOrder = new Map(statements.map((s, idx) => [s.id, idx]));

  for (const bucket of buckets.values()) {
    if (bucket.length <= 1) continue;

    const clusters: Transaction[][] = [];
    for (const tx of bucket) {
      const targetCluster = clusters.find((cl) =>
        isSameTransactionDescription(
          cl[0].rawDescription,
          cl[0].merchant,
          tx.rawDescription,
          tx.merchant
        )
      );
      if (targetCluster) {
        targetCluster.push(tx);
      } else {
        clusters.push([tx]);
      }
    }

    for (const group of clusters) {
      if (group.length <= 1) continue;
      const perStmtCounts = new Map<string, number>();
      for (const tx of group) {
        perStmtCounts.set(tx.statementId, (perStmtCounts.get(tx.statementId) ?? 0) + 1);
      }
      if (perStmtCounts.size <= 1) {
        // All entries came from the same single statement -> legitimate same-day purchases
        continue;
      }

      const maxAllowed = Math.max(...perStmtCounts.values());
      if (group.length <= maxAllowed) continue;

      // Sort highest priority first: user manual edits > learned rules > earlier uploaded statement
      const ranked = [...group].sort((a, b) => {
        const pDiff =
          sourcePriority(b.classificationSource) - sourcePriority(a.classificationSource);
        if (pDiff !== 0) return pDiff;
        return (stmtOrder.get(a.statementId) ?? 9999) - (stmtOrder.get(b.statementId) ?? 9999);
      });

      for (let i = maxAllowed; i < ranked.length; i++) {
        dropIds.add(ranked[i].id);
      }
    }
  }

  if (dropIds.size === 0) {
    return { transactions, statements, removedCount: 0 };
  }

  const nextTransactions = transactions.filter((t) => !dropIds.has(t.id));
  const remainingCountByStmt = new Map<string, number>();
  for (const tx of nextTransactions) {
    remainingCountByStmt.set(
      tx.statementId,
      (remainingCountByStmt.get(tx.statementId) ?? 0) + 1
    );
  }

  const nextStatements = statements
    .filter((s) => (remainingCountByStmt.get(s.id) ?? 0) > 0)
    .map((s) => ({
      ...s,
      transactionCount: remainingCountByStmt.get(s.id) ?? s.transactionCount,
    }));

  return {
    transactions: nextTransactions,
    statements: nextStatements,
    removedCount: dropIds.size,
  };
}
