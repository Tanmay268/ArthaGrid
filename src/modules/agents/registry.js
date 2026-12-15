// The specialist agents. An "agent" here is a named job with an ALLOW-LIST of
// MCP tools. The supervisor (orchestrator.js) hands work to them; an agent can
// never call a tool that is not on its list, even if the model asks for it.

const agents = {
    analytics: {
        title: 'Analytics Agent',
        description: 'Totals, trends, comparisons, ratios and transaction look-ups.',
        tools: ['get_financial_summary', 'analyze_revenue_trends', 'compare_expenses', 'calculate_financial_ratios', 'get_transaction_details'],
    },
    anomaly: {
        title: 'Anomaly Agent',
        description: 'Finds unusual expenses and shows the evidence.',
        tools: ['detect_anomalies', 'get_transaction_details'],
    },
    transaction_intelligence: {
        title: 'Transaction Intelligence Agent',
        description: 'Looks at uploaded statements and suggests categories. Cannot import.',
        tools: ['get_imported_statements', 'get_unclassified_transactions', 'analyze_statement_import', 'categorize_transactions'],
    },
    forecasting: {
        title: 'Forecasting Agent',
        description: 'Projects spending or income for the coming months.',
        tools: ['forecast_spending', 'analyze_revenue_trends'],
    },
    reporting: {
        title: 'Reporting Agent',
        description: 'Builds reports and proposes saving them (the user approves).',
        tools: ['generate_financial_report', 'save_analysis'],
    },
};

// The model-driven loop (unrecognised questions) may use every read-only tool.
const READ_ONLY_FOR_LOOP = Object.entries(agents).flatMap(([, a]) => a.tools).filter((t) => t !== 'save_analysis');

const agentForTool = (tool) => Object.entries(agents).find(([, a]) => a.tools.includes(tool))?.[0] || 'analytics';

module.exports = { agents, READ_ONLY_FOR_LOOP, agentForTool };
