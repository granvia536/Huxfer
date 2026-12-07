import React, { useMemo } from 'react';
import { Check, Loader2, RefreshCw, X } from 'lucide-react';
import type { BankAccount, SavingsInsight } from '../types/ledger';
import { formatWholeCurrency } from '../utils/format';

interface SavingsInsightsViewProps {
  aiInsights: SavingsInsight[];
  deterministicInsights: SavingsInsight[];
  accounts: BankAccount[];
  selectedAccountId: string | 'all';
  currency: string;
  hasTransactions: boolean;
  lastAiAuditAt: string | null;
  isAuditing: boolean;
  auditError: string | null;
  onChangeAccountId: (id: string | 'all') => void;
  onRunAiAudit: () => Promise<void>;
  onUpdateInsightStatus: (
    id: string,
    status: 'open' | 'saved' | 'dismissed'
  ) => Promise<void>;
  onGoToUpload: () => void;
}

function opportunityLabel(type: SavingsInsight['opportunityType']): string {
  switch (type) {
    case 'recurring_subscription':
      return 'Recurring Subscription';
    case 'category_creep':
      return 'Spending Creep';
    case 'frequent_discretionary':
      return 'Frequent Discretionary';
    case 'duplicate_charge':
      return 'Duplicate Charge';
    default:
      return 'Bill Optimization';
  }
}

export const SavingsInsightsView: React.FC<SavingsInsightsViewProps> = ({
  aiInsights,
  deterministicInsights,
  accounts,
  selectedAccountId,
  currency,
  hasTransactions,
  lastAiAuditAt,
  isAuditing,
  auditError,
  onChangeAccountId,
  onRunAiAudit,
  onUpdateInsightStatus,
  onGoToUpload,
}) => {
  const combinedInsights = useMemo(() => {
    const activeAi = aiInsights.filter((i) => i.status !== 'dismissed');
    return [...activeAi, ...deterministicInsights];
  }, [aiInsights, deterministicInsights]);

  const totalAnnualPotential = useMemo(() => {
    const sourceList =
      aiInsights.some((i) => i.status !== 'dismissed')
        ? aiInsights.filter((i) => i.status !== 'dismissed')
        : deterministicInsights;
    return sourceList.reduce((s, i) => s + i.annualImpact, 0);
  }, [aiInsights, deterministicInsights]);

  const totalMonthlyPotential = totalAnnualPotential / 12;

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Potential Annual Savings Identified
            </p>
            <div className="mt-1.5 flex items-baseline gap-4 flex-wrap">
              <span className="text-3xl font-display font-bold text-emerald-700 font-mono tabular-nums">
                {formatWholeCurrency(totalAnnualPotential, currency)}/yr
              </span>
              <span className="text-sm font-mono text-slate-600 tabular-nums">
                ({formatWholeCurrency(totalMonthlyPotential, currency)}/mo across{' '}
                {combinedInsights.length}{' '}
                {combinedInsights.length === 1 ? 'opportunity' : 'opportunities'})
              </span>
            </div>
            {lastAiAuditAt && (
              <p className="text-xs text-slate-500 mt-1.5">
                Last deep audit run on{' '}
                {new Date(lastAiAuditAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <select
              value={selectedAccountId}
              onChange={(e) => onChangeAccountId(e.target.value)}
              aria-label="Filter insights by account"
              className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-800"
            >
              <option value="all">All {accounts.length} Accounts</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={!hasTransactions || isAuditing}
              onClick={onRunAiAudit}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isAuditing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Analyzing Spending...
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4" />
                  Run Deep Savings Audit (online only)
                </>
              )}
            </button>
          </div>
        </div>

        {auditError && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-900 text-sm"
          >
            {auditError}
          </div>
        )}
      </section>

      {!hasTransactions ? (
        <section className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <h2 className="text-lg font-semibold text-slate-900">
            No spending history to analyze yet
          </h2>
          <p className="text-sm text-slate-600 max-w-lg mx-auto mt-1.5">
            Upload bank statements across your accounts to spot recurring subscription drain, spending creep, avoidable bank fees, and high-frequency discretionary spending.
          </p>
          <button
            type="button"
            onClick={onGoToUpload}
            className="mt-5 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
          >
            Upload Statements
          </button>
        </section>
      ) : combinedInsights.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <p className="text-sm font-medium text-slate-800">
            Run a Deep Savings Audit to inspect your categorized spending patterns
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Automated pattern rules trigger as soon as 2+ months of statements are uploaded, or click &ldquo;Run Deep Savings Audit&rdquo; above now.
          </p>
        </section>
      ) : (
        <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {combinedInsights.map((item) => (
            <article key={item.id} className="p-6 flex flex-col lg:flex-row lg:items-start justify-between gap-6">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{item.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>{opportunityLabel(item.opportunityType)}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {item.source === 'ai_audit' ? 'Deep Audit' : 'Pattern Detection'}
                  </span>
                  {item.status === 'saved' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-emerald-700">
                        Marked as savings goal
                      </span>
                    </>
                  )}
                </div>

                <h3 className="text-base font-semibold text-slate-900">
                  {item.title}
                </h3>

                <p className="text-sm text-slate-600 leading-relaxed">
                  {item.evidence}
                </p>

                <p className="text-sm text-slate-900 font-medium leading-relaxed">
                  Action: {item.recommendation}
                </p>

                {item.merchants.length > 0 && (
                  <p className="text-xs text-slate-500 font-mono">
                    Merchants: {item.merchants.join(' · ')}
                  </p>
                )}
              </div>

              <div className="lg:text-right shrink-0 flex flex-row lg:flex-col items-center lg:items-end justify-between gap-4 border-t lg:border-t-0 pt-4 lg:pt-0 border-slate-100">
                <div>
                  <div className="text-xl font-mono font-bold text-emerald-700 tabular-nums">
                    +{formatWholeCurrency(item.annualImpact, currency)}/yr
                  </div>
                  <div className="text-xs font-mono text-slate-500 tabular-nums">
                    {formatWholeCurrency(item.monthlyImpact, currency)}/mo potential
                  </div>
                </div>

                {item.source === 'ai_audit' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateInsightStatus(
                          item.id,
                          item.status === 'saved' ? 'open' : 'saved'
                        )
                      }
                      className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                        item.status === 'saved'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                      {item.status === 'saved' ? 'Target Saved' : 'Target Cut'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateInsightStatus(item.id, 'dismissed')}
                      aria-label="Dismiss insight"
                      className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100 transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
