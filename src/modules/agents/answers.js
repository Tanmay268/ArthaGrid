// Plain-code answers, used when the AI is off, rate-limited or out of quota.
// Every sentence is built from tool results, so figures are always exact.

const inr = (n) => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const pctText = (p) => (p === null || p === undefined ? 'n/a' : `${p > 0 ? '+' : ''}${p}%`);
const span = (p) => `${p.startDate} to ${p.endDate}`;

const byTool = (results) => Object.fromEntries(results.filter((r) => r.ok).map((r) => [r.tool, r.data]));

const lines = {
    get_financial_summary: (d) => {
        if (!d.transactionCount) return `You have no transactions between ${span(d.period)}.`;
        const top = d.categoryDistribution.expense[0];
        return [`Between ${span(d.period)} you earned ${inr(d.totalIncome)} and spent ${inr(d.totalExpenses)}, leaving ${inr(d.netBalance)}.`,
            d.indicators.savingsRatePercent !== null ? `That is a savings rate of ${d.indicators.savingsRatePercent}%.` : null,
            top ? `Your biggest expense category was ${top.category} (${inr(top.total)}, ${top.sharePercent}% of spending).` : null].filter(Boolean).join(' ');
    },
    analyze_revenue_trends: (d) => {
        if (!d.periods.length) return 'There is no data for that period.';
        const last = d.periods[d.periods.length - 1];
        return `Looking ${d.aggregationPeriod}, the latest period (${last.label || last.period}) had income of ${inr(last.income)} and expenses of ${inr(last.expenses)}. Income trend: ${d.incomeTrend.replace('_', ' ')}; expense trend: ${d.expenseTrend.replace('_', ' ')}.`;
    },
    compare_expenses: (d) => {
        const head = `Expenses were ${inr(d.currentPeriod.total)} in ${span(d.currentPeriod)} compared with ${inr(d.previousPeriod.total)} in ${span(d.previousPeriod)} (${d.changePercent === null ? 'no percentage available' : pctText(d.changePercent)}).`;
        const c = d.largestContributors[0];
        return c ? `${head} The biggest increase came from ${c.category} (+${inr(c.increase)}).` : head;
    },
    calculate_financial_ratios: (d) => `Savings rate: ${d.savingsRatePercent ?? 'n/a'}%. Expenses are ${d.expenseToIncomeRatio ?? 'n/a'} times income. ${d.categoryConcentration.topCategory ? `${d.categoryConcentration.topCategory.category} takes ${d.categoryConcentration.topCategory.sharePercent}% of your spending.` : ''}`.trim(),
    get_transaction_details: (d) => (d.transactions.length
        ? `Found ${d.total} transaction(s). Most recent: ${d.transactions.slice(0, 5).map((t) => `${t.date} ${t.category} ${inr(t.amount)}`).join('; ')}.`
        : 'No matching transactions.'),
    detect_anomalies: (d) => {
        if (!d.totalFlagged) return `No unusual expenses were found between ${span(d.period)}${d.categoriesSkipped.length ? ` (${d.categoriesSkipped.length} categor${d.categoriesSkipped.length > 1 ? 'ies' : 'y'} had too little history to check)` : ''}.`;
        const top = d.anomalies.slice(0, 3).map((a) => `${a.date} ${a.category} ${inr(a.amount)} (usual about ${inr(a.baseline.mean)})`).join('; ');
        return `${d.totalFlagged} expense(s) look unusually large: ${top}. These are statistical outliers, not proof of a problem.`;
    },
    forecast_spending: (d) => (d.available
        ? `Based on ${d.monthsOfHistory} months of history (${d.method.replace(/_/g, ' ')}), expected ${d.metric}: ${d.forecast.map((f) => `${f.month} about ${inr(f.expected)} (range ${inr(f.low)} to ${inr(f.high)})`).join('; ')}. ${d.caveats[0]}`
        : d.reason),
    generate_financial_report: (d) => `Report for ${span(d.period)}: income ${inr(d.overview.totalIncome)}, expenses ${inr(d.overview.totalExpenses)}, net ${inr(d.overview.netBalance)}. ${d.observations.slice(0, 3).map((o) => o.text).join(' ')} ${d.dataLimitations[0] || ''}`.trim(),
    save_analysis: () => 'I prepared a draft report. Please review it and use the Approve button to save it; nothing is saved until you do.',
    get_imported_statements: (d) => (d.statements.length ? `You have ${d.statements.length} recent statement upload(s): ${d.statements.slice(0, 5).map((s) => `${s.fileName} (${s.status})`).join('; ')}.` : 'You have not uploaded any statements yet.'),
    get_unclassified_transactions: (d) => `${d.ledger.length} ledger transaction(s) and ${d.stagedStatementRows.length} uploaded row(s) still need a category.`,
    analyze_statement_import: (d) => `This statement has ${d.totalDetected} rows: ${d.validNew} new, ${d.potentialDuplicates} possible duplicates, ${d.needReview} needing review and ${d.uncategorized} without a category.`,
    categorize_transactions: (d) => `I have ${d.suggestions.length} category suggestion(s) and ${d.unresolved} row(s) I could not decide. Nothing has been changed; apply suggestions in the review screen.`,
};

const buildAnswer = (results, { notices = [] } = {}) => {
    const parts = [];
    for (const r of results) {
        if (r.ok && lines[r.tool]) parts.push(lines[r.tool](r.data));
        else if (!r.ok) parts.push(`I could not run "${r.tool.replace(/_/g, ' ')}": ${r.error}`);
    }
    return [...parts, ...notices].filter(Boolean).join('\n\n') || 'I could not find anything to report.';
};

const HELP = 'I can summarise your spending, show trends, compare periods, find unusual expenses, forecast the next months, build reports, and look at uploaded statements. Try: "How much did I spend last month?" or "Why did my expenses go up in March?"';

module.exports = { buildAnswer, byTool, inr, HELP };
