const { parsePeriod, defaultPeriod, previousPeriod } = require('./periods');

// Decides WHAT the user is asking, with plain keyword rules (no AI call).
// Free-tier friendly: routing costs zero quota, and it works when Gemini is down.
// Anything unrecognised becomes "general", which is the only case where the
// model is allowed to choose tools itself.

const RULES = [
    { intent: 'report', words: /\b(report|full review|financial review|health (check|assessment)|overall)\b/ },
    { intent: 'forecast', words: /\b(forecast|predict|projection|project(ed)?|next (month|quarter|few months)|will i (spend|save)|expected)\b/ },
    { intent: 'anomaly', words: /\b(anomal|unusual|suspicious|outlier|strange|odd|spike|unexpected|weird)\w*/ },
    { intent: 'compare', words: /\b(compare|compared|versus|vs\.?|difference|changed?|more than|less than|increase[d]?|decrease[d]?|went up|go up|gone up|why .*(up|higher|more))\b/ },
    { intent: 'trends', words: /\b(trend|growth|growing|over time|month by month|monthly|weekly|quarterly|revenue)\b/ },
    { intent: 'ratios', words: /\b(ratio|savings? rate|save|saving|concentration|health)\b/ },
    { intent: 'statement', words: /\b(statement|upload|import(ed)?|bank file|duplicate)\w*/ },
    { intent: 'categorize', words: /\b(categori[sz]e|uncategori[sz]ed|unclassified|needs? (a )?category|classify)\w*/ },
    { intent: 'transactions', words: /\b(transactions?|list|show me|biggest|largest|recent|payments?|purchases?)\b/ },
    { intent: 'summary', words: /\b(summary|summari[sz]e|how much|how (am|did) i|spen[dt]\w*|income|expenses?|balance|earn\w*)\b/ },
];

const classify = (message, now = new Date()) => {
    const text = String(message || '').toLowerCase();
    const hit = RULES.find((r) => r.words.test(text));
    const intent = hit ? hit.intent : 'general';
    const period = parsePeriod(text, now) || defaultPeriod(now);
    return { intent, period, previous: previousPeriod(period), explicitPeriod: !period.isDefault };
};

module.exports = { classify, RULES };
