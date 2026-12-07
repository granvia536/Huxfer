export type CategoryKind = 'essential' | 'discretionary' | 'income' | 'transfer';

export type AccountType = 'checking' | 'credit_card' | 'savings' | 'other';

export interface BankAccount {
  id: string;
  name: string;
  institution: string;
  accountType: AccountType;
  lastFour: string;
  color: string;
}

export interface CategoryDefinition {
  id: string;
  name: string;
  monthlyBudget: number | null;
  kind: CategoryKind;
  color: string;
  description: string;
}

export interface BankStatement {
  id: string;
  accountId: string;
  filename: string;
  bankName: string;
  accountLabel: string;
  statementMonth: string; // YYYY-MM
  periodStart: string; // YYYY-MM-DD
  periodEnd: string; // YYYY-MM-DD
  currency: string;
  totalOutflow: number;
  totalInflow: number;
  transactionCount: number;
  uploadedAt: string;
}

export type ClassificationSource = 'ml_model' | 'learned_rule' | 'user_override';

export interface Transaction {
  id: string;
  statementId: string;
  accountId: string;
  statementMonth: string; // YYYY-MM
  date: string; // YYYY-MM-DD
  merchant: string;
  rawDescription: string;
  amount: number;
  type: 'debit' | 'credit';
  category: string;
  confidence: number;
  classificationSource: ClassificationSource;
  notes?: string;
  splitGroupId?: string;
  splitTotalAmount?: number;
}

export interface MerchantRule {
  id: string;
  pattern: string;
  category: string;
  updatedAt: string;
  hitCount: number;
}

export type OpportunityType =
  | 'recurring_subscription'
  | 'category_creep'
  | 'frequent_discretionary'
  | 'bill_optimization'
  | 'duplicate_charge';

export interface SavingsInsight {
  id: string;
  title: string;
  category: string;
  opportunityType: OpportunityType;
  monthlyImpact: number;
  annualImpact: number;
  evidence: string;
  recommendation: string;
  merchants: string[];
  status: 'open' | 'saved' | 'dismissed';
  source: 'deterministic' | 'ai_audit';
}

export interface RecurringMerchant {
  merchant: string;
  category: string;
  accountId: string;
  averageAmount: number;
  minAmount: number;
  maxAmount: number;
  monthsDetected: string[];
  annualizedCost: number;
  latestDate: string;
}

export interface CategoryForecast {
  category: string;
  kind: CategoryKind;
  color: string;
  expectedAmount: number;
  recurringPortion: number;
  variablePortion: number;
  lowEstimate: number;
  highEstimate: number;
  budgetTarget: number | null;
  historicalSameMonth: number | null;
  trailingAverage: number;
}

export interface MonthlyCalendarPoint {
  monthIndex: number; // 1..12
  monthShort: string; // Jan..Dec
  monthFull: string;
  actualSpend: number | null;
  actualYearMonth: string | null;
  projectedSpend: number;
  recurringBaseline: number;
  seasonalIndex: number; // 1.0 = average
  hasStatement: boolean;
  accountsCoveredCount: number;
  accountIdsCovered: string[];
}

export interface ForecastReport {
  targetMonthIndex: number; // 1..12
  targetMonthName: string;
  selectedAccountId: string | 'all';
  currency: string;
  monthsUploadedCount: number;
  expectedTotalSpend: number;
  recurringTotal: number;
  variableTotal: number;
  lowEstimate: number;
  highEstimate: number;
  sameMonthPriorActual: number | null;
  annualAverageMonthlySpend: number;
  categoryBreakdown: CategoryForecast[];
  calendarProfile: MonthlyCalendarPoint[];
  recurringMerchants: RecurringMerchant[];
}

export interface LedgerState {
  currency: string;
  categoriesSeedVersion?: number;
  updatedAt?: string;
  accounts: BankAccount[];
  categories: CategoryDefinition[];
  statements: BankStatement[];
  transactions: Transaction[];
  merchantRules: MerchantRule[];
  aiInsights: SavingsInsight[];
  lastAiAuditAt: string | null;
}

export interface LedgerResponse {
  state: LedgerState;
  forecast: ForecastReport;
  deterministicInsights: SavingsInsight[];
}
