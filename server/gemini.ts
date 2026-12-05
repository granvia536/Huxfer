import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { extractText } from 'unpdf';
import type {
  BankAccount,
  CategoryDefinition,
  MerchantRule,
} from '../src/types/ledger.ts';
import {
  categorizeTransactionDeterministic,
  parsePdfStatementLocally,
} from './localPdfParser.ts';

export type ParserMode = 'auto' | 'local';

export interface ParsedStatementResult {
  bankName: string;
  accountLabel: string;
  statementAccountType: 'checking' | 'credit_card' | 'savings';
  detectedLastFour: string;
  matchedAccountId: string | null;
  statementMonth: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  parserUsed?: 'ai' | 'local_instant' | 'local_fallback';
  parserNotice?: string;
  transactions: Array<{
    date: string;
    merchant: string;
    rawDescription: string;
    amount: number;
    type: 'debit' | 'credit';
    category: string;
    confidence: number;
  }>;
}

export interface AiSavingsSuggestion {
  title: string;
  category: string;
  opportunityType:
    | 'recurring_subscription'
    | 'category_creep'
    | 'frequent_discretionary'
    | 'bill_optimization'
    | 'duplicate_charge';
  monthlyImpact: number;
  annualImpact: number;
  evidence: string;
  recommendation: string;
  merchants: string[];
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('try again later') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed')
  );
}

export function extractReadableGeminiError(err: unknown): {
  status: number;
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  let status = 500;
  let parsedMsg = raw;

  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart !== -1) {
      const obj = JSON.parse(raw.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (obj?.error) {
        if (typeof obj.error.code === 'number') status = obj.error.code;
        if (typeof obj.error.message === 'string' && obj.error.message) {
          parsedMsg = obj.error.message;
        }
      }
    }
  } catch {
    // Keep raw message if not JSON
  }

  if (status === 503 || raw.includes('UNAVAILABLE') || raw.toLowerCase().includes('high demand')) {
    return {
      status: 503,
      message:
        'The AI statement parser is temporarily experiencing high demand even after automatic retries. Your files are still queued—please tap Retry in a few seconds.',
    };
  }
  if (status === 429 || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message:
        'Rate limit reached while processing statements. Please wait a moment and try again, or verify your API key quota in Settings > Secrets.',
    };
  }
  if (status === 403 || status === 400 || raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
    return {
      status: status === 403 ? 403 : 400,
      message:
        'Please check that your Gemini API key is configured and valid in Settings > Secrets.',
    };
  }

  return {
    status: status >= 400 && status <= 599 ? status : 500,
    message: parsedMsg,
  };
}

function isNonKeyAiFailure(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('gemini_api_key is not configured')
  ) {
    return false;
  }
  return isTransientGeminiError(err) || msg.includes('timed out');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out (${timeoutMs}ms)`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateWithFallback<T>(
  runForModel: (model: string, useThinkingConfig: boolean) => Promise<T>,
  onRetry?: (info: {
    attempt: number;
    maxAttempts: number;
    nextModel: string;
    waitMs: number;
  }) => void,
  perAttemptTimeoutMs = 8000
): Promise<T> {
  const attempts: Array<{ model: string; useThinkingConfig: boolean; baseDelayMs: number }> = [
    { model: 'gemini-4-hydrogen', useThinkingConfig: true, baseDelayMs: 350 },
    { model: 'gemini-3.1-flash-lite', useThinkingConfig: false, baseDelayMs: 0 },
  ];

  let lastError: unknown;
  for (let idx = 0; idx < attempts.length; idx++) {
    const step = attempts[idx];
    try {
      return await withTimeout(
        runForModel(step.model, step.useThinkingConfig),
        perAttemptTimeoutMs,
        step.model
      );
    } catch (err) {
      lastError = err;
      const isLast = idx === attempts.length - 1;
      if (!isNonKeyAiFailure(err) || isLast) {
        throw err;
      }
      const waitMs = step.baseDelayMs;
      const nextStep = attempts[idx + 1];
      if (onRetry && nextStep) {
        onRetry({
          attempt: idx + 2,
          maxAttempts: attempts.length,
          nextModel: nextStep.model,
          waitMs,
        });
      }
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }
  throw lastError;
}

async function tryExtractPdfText(pdfBuffer: Buffer): Promise<string | null> {
  try {
    const result = await extractText(new Uint8Array(pdfBuffer), {
      mergePages: true,
    });
    const rawText = typeof result?.text === 'string' ? result.text.trim() : '';
    // Require meaningful text with digits (dates/amounts) so scanned/image PDFs still use PDF vision
    const alphaNumCount = (rawText.match(/[A-Za-z0-9]/g) ?? []).length;
    const digitCount = (rawText.match(/\d/g) ?? []).length;
    if (rawText.length >= 80 && alphaNumCount >= 50 && digitCount >= 8) {
      return rawText.slice(0, 140_000);
    }
    return null;
  } catch {
    return null;
  }
}

export async function parseAndCategorizePdfStatement(params: {
  pdfBuffer: Buffer;
  filename: string;
  categories: CategoryDefinition[];
  accounts: BankAccount[];
  learnedRules: MerchantRule[];
  selectedAccountId?: string;
  overrideMonth?: string;
  parserMode?: ParserMode;
  onStatusUpdate?: (message: string) => void;
}): Promise<ParsedStatementResult> {
  const mode: ParserMode = params.parserMode === 'local' ? 'local' : 'auto';

  if (mode === 'local') {
    params.onStatusUpdate?.(`Parsing ${params.filename} locally on server...`);
    const localResult = await parsePdfStatementLocally({
      pdfBuffer: params.pdfBuffer,
      filename: params.filename,
      categories: params.categories,
      accounts: params.accounts,
      learnedRules: params.learnedRules,
      overrideMonth: params.overrideMonth,
    });
    if (localResult && localResult.transactions.length > 0) {
      return {
        ...localResult,
        parserUsed: 'local_instant',
        parserNotice: `Parsed immediately on-server using Local PDF Parser (${localResult.transactions.length} transactions).`,
      };
    }
    params.onStatusUpdate?.(
      `${params.filename} looks like a scanned image PDF — trying AI vision parser...`
    );
  }

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch (keyErr) {
    const localFallback = await parsePdfStatementLocally({
      pdfBuffer: params.pdfBuffer,
      filename: params.filename,
      categories: params.categories,
      accounts: params.accounts,
      learnedRules: params.learnedRules,
      overrideMonth: params.overrideMonth,
    });
    if (localFallback && localFallback.transactions.length > 0) {
      return {
        ...localFallback,
        parserUsed: 'local_fallback',
        parserNotice: `Parsed immediately on-server via Local PDF Parser (${localFallback.transactions.length} transactions).`,
      };
    }
    throw keyErr;
  }
  const categoryListText = params.categories
    .map((c) => `- "${c.name}" (${c.kind}): ${c.description}`)
    .join('\n');

  const accountsText = params.accounts
    .map(
      (a) =>
        `- id: "${a.id}", name: "${a.name}", institution: "${a.institution}", type: "${a.accountType}", lastFour: "${a.lastFour || 'unknown'}"`
    )
    .join('\n');

  const rulesText =
    params.learnedRules.length > 0
      ? params.learnedRules
          .slice(0, 80)
          .map((r) => `- "${r.pattern}" -> "${r.category}"`)
          .join('\n')
      : 'None yet.';

  const targetAccount =
    params.selectedAccountId && params.selectedAccountId !== 'auto'
      ? params.accounts.find((a) => a.id === params.selectedAccountId)
      : undefined;

  const systemInstruction = `You are a high-precision multilingual financial document parser and ML transaction classifier.
Extract every transaction from the attached bank or credit card statement PDF accurately (supporting English, Spanish, French, German, Portuguese, etc.).
Rules:
1. Extract ALL individual debit and credit transactions listed in the statement. Never fabricate transactions, never skip transactions, and never include running balance summaries, previous balance lines, or total summary rows as transactions.
2. Normalize "merchant" into a clean, concise, human-readable merchant name (e.g., "Whole Foods Market" instead of "POS DEB 4821 WHOLEFDS MKT #1024 AUSTIN TX"). Keep the original statement text in "rawDescription".
3. "amount" must always be a positive decimal number using "." as decimal separator (e.g., convert European "1.234,56 €" to 1234.56). Use "type": "debit" for money spent, charges, purchases, withdrawals, fees, or outgoing payments; use "type": "credit" for payroll deposits, refunds, cash back, abonos, devoluciones, or incoming card payments.
4. Assign "category" strictly to ONE of the user's defined category names listed below. Never invent a category name not in the list.
5. Inter-account transfers (transferring between own checking/savings accounts, Bizum) MUST be categorized as "Transfers", and credit card bill payments / loan repayments (e.g., paying a credit card from checking, "pago tarjeta") MUST be categorized as "Debt Payments" (if present in the defined categories) so multi-account totals never double-count spending.
6. Respect any learned merchant rules provided by the user when a merchant matches.
7. Set "confidence" between 0.0 and 1.0 reflecting how certain the category assignment is.
8. Convert every transaction's exact posting/transaction date strictly to YYYY-MM-DD (European/Spanish dates like "25/10/2026" or "03-11-26" are DD/MM/YYYY -> "2026-10-25" and "2026-11-03", never swap day and month). NEVER force transactions from different calendar months into a single month: if a statement spans October and November, October items must have YYYY-10-DD dates and November items must have YYYY-11-DD dates. Set "statementMonth" to the statement's primary closing month in YYYY-MM, and detect the 3-letter ISO currency code (e.g. EUR, USD, GBP, COP, MXN, ARS, CAD).
9. Detect "statementAccountType":
   - Use "checking" for current / checking bank accounts (e.g. Cuenta Corriente, Extracto de Cuenta, Movimientos de Cuenta, List of transactions, Current Account, Checking, IBAN account statements, even if they list debit card purchases like "Tarj. :*316400").
   - Use "credit_card" ONLY for dedicated credit card statements (e.g. Extracto de Tarjeta de Crédito, Crédito Santander, Credit Card Statement, Visa/Mastercard/Amex card bill with credit limit / card billing cycle).
   - Use "savings" for dedicated savings accounts (Cuenta de Ahorro).
10. Detect the last 4 digits of the account or card number shown at the top/header of the PDF ("detectedLastFour"), and match "matchedAccountId" ONLY to a user account of the SAME accountType:
   - For credit card statements with masked digits like "**********948506", take the FINAL 4 digits ("8506", never 3 digits like "506"), and ignore any linked "Cuenta de cargo" checking IBAN. On credit card statements, negative "PAGO -315,82 €" rows are card repayments -> type: "credit", category: "Debt Payments".
   - For current/checking statements with a spaced IBAN like "ES53 007 5 00 02 2 906 7014 979 4", remove spaces and take the final 4 digits ("9794"). Ignore debit card suffixes inside transaction rows (like "Tarj. :*316400").`;

  const extractedText = await tryExtractPdfText(params.pdfBuffer);

  const prompt = `Filename: ${params.filename}
${
  targetAccount
    ? `Target User Account: id="${targetAccount.id}", name="${targetAccount.name}" (${targetAccount.accountType}, ${targetAccount.institution})`
    : 'Auto-match statement to the closest user account if possible.'
}
${
  params.overrideMonth
    ? `User specified statement month: ${params.overrideMonth}`
    : 'Auto-detect statementMonth (YYYY-MM) from statement period or transaction dates.'
}

User Accounts:
${accountsText}

Defined Spending Categories (choose exact name):
${categoryListText}

Learned User Classification Rules:
${rulesText}

${
  extractedText
    ? `Extracted Bank Statement Text:\n---\n${extractedText}\n---\n\nParse every transaction from the extracted bank statement text above and return structured JSON.`
    : 'Parse the attached PDF bank statement and return structured JSON.'
}`;

  const contents = extractedText
    ? prompt
    : {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: params.pdfBuffer.toString('base64'),
            },
          },
          { text: prompt },
        ],
      };

  let parsed: ParsedStatementResult;
  try {
    const response = await generateWithFallback(
      (model, useThinkingConfig) =>
        ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            ...(useThinkingConfig
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                bankName: {
                  type: Type.STRING,
                  description: 'Name of the financial institution issuing the statement.',
                },
                accountLabel: {
                  type: Type.STRING,
                  description: 'Short account label such as Current Account •••• 4821 or Credit Card •••• 9102.',
                },
                statementAccountType: {
                  type: Type.STRING,
                  description: 'Must be "checking" (for current/checking bank accounts), "credit_card" (for credit card statements), or "savings".',
                },
                detectedLastFour: {
                  type: Type.STRING,
                  description: 'Last 4 digits of the account or card if present, else empty string.',
                },
                matchedAccountId: {
                  type: Type.STRING,
                  description: 'Matching user account id of the SAME accountType, or empty string.',
                },
                statementMonth: {
                  type: Type.STRING,
                  description: 'Primary statement month in YYYY-MM format.',
                },
                periodStart: {
                  type: Type.STRING,
                  description: 'Statement start date in YYYY-MM-DD format.',
                },
                periodEnd: {
                  type: Type.STRING,
                  description: 'Statement end date in YYYY-MM-DD format.',
                },
                currency: {
                  type: Type.STRING,
                  description: '3-letter ISO currency code such as USD, GBP, EUR.',
                },
                transactions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      date: { type: Type.STRING },
                      merchant: { type: Type.STRING },
                      rawDescription: { type: Type.STRING },
                      amount: { type: Type.NUMBER },
                      type: { type: Type.STRING },
                      category: { type: Type.STRING },
                      confidence: { type: Type.NUMBER },
                    },
                    required: [
                      'date',
                      'merchant',
                      'rawDescription',
                      'amount',
                      'type',
                      'category',
                      'confidence',
                    ],
                  },
                },
              },
              required: [
                'bankName',
                'accountLabel',
                'statementAccountType',
                'detectedLastFour',
                'matchedAccountId',
                'statementMonth',
                'periodStart',
                'periodEnd',
                'currency',
                'transactions',
              ],
            },
          },
        }),
      ({ attempt, maxAttempts }) => {
        params.onStatusUpdate?.(
          `Trying backup AI model for ${params.filename} (${attempt}/${maxAttempts})...`
        );
      },
      extractedText ? 7000 : 25000
    );

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('The model returned an empty response while parsing the PDF statement.');
    }
    parsed = JSON.parse(rawText) as ParsedStatementResult;
  } catch (aiErr) {
    params.onStatusUpdate?.(
      `Switching to instant on-server parser for ${params.filename}...`
    );
    const localFallback = await parsePdfStatementLocally({
      pdfBuffer: params.pdfBuffer,
      filename: params.filename,
      categories: params.categories,
      accounts: params.accounts,
      learnedRules: params.learnedRules,
      overrideMonth: params.overrideMonth,
    });
    if (localFallback && localFallback.transactions.length > 0) {
      return {
        ...localFallback,
        parserUsed: 'local_fallback',
        parserNotice: `Parsed immediately on-server via Local PDF Parser (${localFallback.transactions.length} transactions).`,
      };
    }
    throw aiErr;
  }
  const validCategoryNames = new Set(params.categories.map((c) => c.name));
  const fallbackCategory =
    params.categories.find((c) => c.name === 'Other')?.name ??
    params.categories[0]?.name ??
    'Other';

  const normalizedTransactions = (parsed.transactions ?? [])
    .filter((t) => typeof t.amount === 'number' && Number.isFinite(t.amount) && t.amount > 0)
    .map((t) => {
      const normalizedType: 'debit' | 'credit' =
        String(t.type).toLowerCase() === 'credit' ? 'credit' : 'debit';
      let category = validCategoryNames.has(t.category) ? t.category : fallbackCategory;
      if (
        normalizedType === 'credit' &&
        validCategoryNames.has('Income & Deposits') &&
        category === fallbackCategory
      ) {
        category = 'Income & Deposits';
      }
      return {
        date: /^\d{4}-\d{2}-\d{2}$/.test(t.date)
          ? t.date
          : `${params.overrideMonth || parsed.statementMonth || '2026-01'}-01`,
        merchant: (t.merchant || t.rawDescription || 'Unknown Merchant').trim().slice(0, 120),
        rawDescription: (t.rawDescription || t.merchant || '').trim().slice(0, 240),
        amount: Math.round(Math.abs(t.amount) * 100) / 100,
        type: normalizedType,
        category,
        confidence:
          typeof t.confidence === 'number'
            ? Math.max(0.1, Math.min(1, Math.round(t.confidence * 100) / 100))
            : 0.85,
      };
    });

  const detectedMonth =
    params.overrideMonth && /^\d{4}-\d{2}$/.test(params.overrideMonth)
      ? params.overrideMonth
      : /^\d{4}-\d{2}$/.test(parsed.statementMonth)
        ? parsed.statementMonth
        : normalizedTransactions[0]?.date.slice(0, 7) || new Date().toISOString().slice(0, 7);

  const detectedLastFour = String(parsed.detectedLastFour || '')
    .replace(/\D/g, '')
    .slice(-4);

  const validAccountIds = new Set(params.accounts.map((a) => a.id));
  const matchedAccountId =
    parsed.matchedAccountId && validAccountIds.has(parsed.matchedAccountId)
      ? parsed.matchedAccountId
      : null;

  const rawStmtType = String(parsed.statementAccountType || '').toLowerCase();
  const statementAccountType: 'checking' | 'credit_card' | 'savings' =
    rawStmtType === 'credit_card'
      ? 'credit_card'
      : rawStmtType === 'savings'
        ? 'savings'
        : 'checking';

  return {
    bankName: (parsed.bankName || 'Bank Statement').trim().slice(0, 80),
    accountLabel: (parsed.accountLabel || 'Primary Account').trim().slice(0, 80),
    statementAccountType,
    detectedLastFour,
    matchedAccountId,
    statementMonth: detectedMonth,
    periodStart: /^\d{4}-\d{2}-\d{2}$/.test(parsed.periodStart)
      ? parsed.periodStart
      : `${detectedMonth}-01`,
    periodEnd: /^\d{4}-\d{2}-\d{2}$/.test(parsed.periodEnd)
      ? parsed.periodEnd
      : `${detectedMonth}-28`,
    currency: /^[A-Z]{3}$/.test(parsed.currency) ? parsed.currency : 'USD',
    parserUsed: 'ai',
    transactions: normalizedTransactions,
  };
}

export async function generateAiSavingsAudit(params: {
  currency: string;
  accountScopeLabel: string;
  monthsCovered: string[];
  monthlyCategoryTotals: Array<{ month: string; category: string; total: number; count: number }>;
  topMerchants: Array<{
    merchant: string;
    category: string;
    totalSpend: number;
    count: number;
    monthsCount: number;
  }>;
  recurringCharges: Array<{
    merchant: string;
    category: string;
    averageAmount: number;
    monthsCount: number;
  }>;
}): Promise<AiSavingsSuggestion[]> {
  const ai = getGeminiClient();

  const systemInstruction = `You are a pragmatic personal finance analyst.
Analyze the user's real categorized spending summary across their accounts and months to identify concrete, specific, high-ROI money-saving opportunities.
Rules:
1. Only cite merchants, categories, counts, and numbers that appear in the provided data. Never invent merchants or amounts.
2. Estimate realistic monthlyImpact and annualImpact (annualImpact = monthlyImpact * 12) for each recommendation.
3. Focus on actionable cuts: unused/overlapping subscriptions across accounts, high-frequency dining/delivery spend, bank fees, utility/insurance renegotiation, or seasonal category spikes.
4. Return 3 to 5 distinct, non-overlapping insights.`;

  const prompt = `Account Scope: ${params.accountScopeLabel}
Currency: ${params.currency}
Months Uploaded (${params.monthsCovered.length}): ${params.monthsCovered.join(', ')}

Monthly Category Totals:
${JSON.stringify(params.monthlyCategoryTotals, null, 2)}

Recurring Charges Detected:
${JSON.stringify(params.recurringCharges, null, 2)}

Top Merchants by Total Spend:
${JSON.stringify(params.topMerchants.slice(0, 30), null, 2)}`;

  const response = await generateWithFallback((model, useThinkingConfig) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        ...(useThinkingConfig
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              category: { type: Type.STRING },
              opportunityType: { type: Type.STRING },
              monthlyImpact: { type: Type.NUMBER },
              annualImpact: { type: Type.NUMBER },
              evidence: { type: Type.STRING },
              recommendation: { type: Type.STRING },
              merchants: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'title',
              'category',
              'opportunityType',
              'monthlyImpact',
              'annualImpact',
              'evidence',
              'recommendation',
              'merchants',
            ],
          },
        },
      },
    })
  );

  const rawText = (response.text ?? '[]').trim();
  const parsed = JSON.parse(rawText) as AiSavingsSuggestion[];
  const allowedTypes = new Set([
    'recurring_subscription',
    'category_creep',
    'frequent_discretionary',
    'bill_optimization',
    'duplicate_charge',
  ]);

  return (Array.isArray(parsed) ? parsed : []).slice(0, 6).map((item) => {
    const monthly = Math.max(0, Math.round((Number(item.monthlyImpact) || 0) * 100) / 100);
    const annual = Math.max(
      monthly * 12,
      Math.round((Number(item.annualImpact) || monthly * 12) * 100) / 100
    );
    const oppType = allowedTypes.has(item.opportunityType)
      ? item.opportunityType
      : 'bill_optimization';
    return {
      title: String(item.title || 'Spending optimization').slice(0, 100),
      category: String(item.category || 'Other').slice(0, 60),
      opportunityType: oppType,
      monthlyImpact: monthly,
      annualImpact: annual,
      evidence: String(item.evidence || '').slice(0, 280),
      recommendation: String(item.recommendation || '').slice(0, 320),
      merchants: Array.isArray(item.merchants)
        ? item.merchants.slice(0, 5).map((m) => String(m))
        : [],
    };
  });
}

export async function recategorizeTransactionsBatch(params: {
  transactions: Array<{
    id: string;
    date: string;
    merchant: string;
    rawDescription: string;
    amount: number;
    type: 'debit' | 'credit';
  }>;
  categories: CategoryDefinition[];
  learnedRules: MerchantRule[];
}): Promise<Array<{ id: string; category: string; confidence: number }>> {
  if (params.transactions.length === 0) return [];
  let ai: GoogleGenAI | null = null;
  try {
    ai = getGeminiClient();
  } catch {
    ai = null;
  }

  const deterministicFallback = (
    items: typeof params.transactions
  ): Array<{ id: string; category: string; confidence: number }> =>
    items.map((tx) => {
      const det = categorizeTransactionDeterministic({
        merchant: tx.merchant,
        rawDescription: tx.rawDescription,
        type: tx.type,
        categories: params.categories,
        learnedRules: params.learnedRules,
      });
      return {
        id: tx.id,
        category: det.category,
        confidence: det.confidence,
      };
    });

  if (!ai) {
    return deterministicFallback(params.transactions);
  }

  const categoryListText = params.categories
    .map((c) => `- "${c.name}" (${c.kind}): ${c.description}`)
    .join('\n');

  const rulesText =
    params.learnedRules.length > 0
      ? params.learnedRules
          .slice(0, 80)
          .map((r) => `- "${r.pattern}" -> "${r.category}"`)
          .join('\n')
      : 'None yet.';

  const validCategoryNames = new Set(params.categories.map((c) => c.name));
  const fallbackCategory =
    params.categories.find((c) => c.name === 'Other')?.name ??
    params.categories[0]?.name ??
    'Other';

  const results: Array<{ id: string; category: string; confidence: number }> = [];
  const chunkSize = 120;

  for (let i = 0; i < params.transactions.length; i += chunkSize) {
    const chunk = params.transactions.slice(i, i + chunkSize);
    try {
      const response = await generateWithFallback(
        (model, useThinkingConfig) =>
          ai!.models.generateContent({
            model,
            contents: `Defined Categories (use exact name):\n${categoryListText}\n\nLearned Rules:\n${rulesText}\n\nTransactions to categorize:\n${JSON.stringify(chunk)}`,
            config: {
              systemInstruction:
                'Classify each transaction strictly into one of the defined categories. Use granular categories (like Restaurants & Cafes for restaurants/coffee/bakeries/delivery, Telephone & Internet for telecom/mobile/fiber bills, IBI for IBI property tax, Taxes for municipal/income/council taxes, Subscriptions for memberships/streaming, Software for apps/cloud/SaaS, Insurance for insurance policies, Bank Fees for bank/ATM/card fees, Transport for transit/fuel/taxi, Travel for flights/hotels, Groceries for supermarkets). Return JSON array of { id, category, confidence }.',
              ...(useThinkingConfig
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    category: { type: Type.STRING },
                    confidence: { type: Type.NUMBER },
                  },
                  required: ['id', 'category', 'confidence'],
                },
              },
            },
          }),
        undefined,
        9000
      );

      const parsed = JSON.parse((response.text ?? '[]').trim()) as Array<{
        id: string;
        category: string;
        confidence: number;
      }>;
      for (const item of Array.isArray(parsed) ? parsed : []) {
        results.push({
          id: String(item.id),
          category: validCategoryNames.has(item.category)
            ? item.category
            : fallbackCategory,
          confidence:
            typeof item.confidence === 'number'
              ? Math.max(0.1, Math.min(1, Math.round(item.confidence * 100) / 100))
              : 0.85,
        });
      }
    } catch {
      results.push(...deterministicFallback(chunk));
    }
  }

  return results;
}

