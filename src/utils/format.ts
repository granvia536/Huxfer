import type { BankAccount, Transaction } from '../types/ledger';

export function formatCurrency(amount: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatWholeCurrency(amount: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount)}`;
  }
}

export function formatYearMonth(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  const date = new Date(y, m - 1, 1);
  return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function getTxMonth(
  tx: Pick<Transaction, 'date' | 'statementMonth'>
): string {
  if (typeof tx.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.date)) {
    return tx.date.slice(0, 7);
  }
  return tx.statementMonth;
}

export function accountTypeLabel(type: BankAccount['accountType']): string {
  switch (type) {
    case 'checking':
      return 'Current Account';
    case 'credit_card':
      return 'Credit Card';
    case 'savings':
      return 'Savings / Joint';
    default:
      return 'Account';
  }
}

export function exportTransactionsCsv(
  transactions: Transaction[],
  accounts: BankAccount[]
): void {
  const accMap = new Map(accounts.map((a) => [a.id, a.name]));
  const escapeCsv = (val: string) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const headers = [
    'Date',
    'Statement Month',
    'Account',
    'Merchant',
    'Raw Description',
    'Type',
    'Amount',
    'Category',
    'Confidence',
    'Source',
  ];

  const rows = transactions.map((t) => [
    t.date,
    t.statementMonth,
    accMap.get(t.accountId) || t.accountId,
    t.merchant,
    t.rawDescription,
    t.type,
    t.amount.toFixed(2),
    t.category,
    `${Math.round(t.confidence * 100)}%`,
    t.classificationSource,
  ]);

  const csvContent =
    [headers, ...rows]
      .map((row) => row.map(escapeCsv).join(','))
      .join('\n') + '\n';

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `huxfer-transactions-${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
