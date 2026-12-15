// Deterministic categorisation rules (step 1 of the pipeline). Plain keyword
// matching on the narration: fast, free, explainable, and tried BEFORE any AI.
//
// Categories are ArthaGrid's existing ones (additive, nothing renamed). Where
// a richer idea has no category of its own it maps like this (docs/statements.md):
//   Groceries -> food          Fuel, Travel -> transport     Rent -> housing
//   Subscriptions -> entertainment    Loan payments, Bank charges, Cash -> other_expense
//   Transfers and Refunds are not categories at all: they are *kinds* of entry.
//
// Each rule: { name, test, expense?, income?, kind?, confidence, note }
//   kind 'transfer' -> moving money between own accounts
//   kind 'refund'   -> money back for an earlier expense (credits only)

const rule = (name, test, rest) => ({ name, test, confidence: 0.9, ...rest });

const RULES = [
    // ── not income / not expense ─────────────────────────────────────────────
    rule('own-transfer', /\bself\b|own a\/?c|own account|internal transfer|sweep (in|out)|trf to self|a\/c to a\/c self/i, { kind: 'transfer', confidence: 0.85, note: 'Looks like a transfer between your own accounts' }),
    rule('refund', /\brefund\b|\brevers(al|ed)\b|\brev[- ]|failed (txn|transaction)|chargeback|\bcashback\b|\bcash back\b/i, { kind: 'refund', confidence: 0.85, note: 'Looks like money returned for an earlier payment' }),

    // ── income ───────────────────────────────────────────────────────────────
    rule('salary', /\bsalary\b|\bsal cr\b|\bpayroll\b|\bsal for\b/i, { income: 'salary' }),
    rule('freelance', /freelanc|consulting fee|professional fee|invoice (no|#)/i, { income: 'freelance', confidence: 0.8 }),
    rule('interest', /\bint(erest)?\.? ?(pd|paid|credit|cr)\b|interest (credit|paid|capitalised)|savings interest|\bint\.?pd\b/i, { income: 'other_income', note: 'Bank interest' }),
    rule('gift', /\bgift\b/i, { income: 'gift', confidence: 0.7 }),

    // ── money-out specifics (checked before generic shopping) ────────────────
    rule('loan-emi', /\bemi\b|\bloan\b|bajaj fin|home loan|car loan|credit card (payment|bill)|\bcc (payment|bill)\b|\bnach\b.*(loan|fin)/i, { expense: 'other_expense', note: 'Loan or credit-card payment' }),
    rule('bank-charges', /\bcharges?\b|\bchrg\b|sms alert|\bamc\b|annual fee|min(imum)? (avg )?bal|gst on|service charge|late (fee|payment)|penalty|debit card fee/i, { expense: 'other_expense', note: 'Bank charge' }),
    rule('insurance', /\binsurance\b|\bpremium\b|\blic of india\b|\blic premium\b|hdfc life|icici pru|star health|max life/i, { expense: 'other_expense', note: 'Insurance' }),
    rule('investment', /dividend|mutual fund|\bsip\b|zerodha|groww|upstox|kuvera|\bnps\b|\bppf\b|\bfd\b|\brd\b|fixed deposit|recurring deposit|\bbse\b|\bnse\b|angel one|smallcase/i, { expense: 'investment', income: 'investment', confidence: 0.85 }),
    rule('rent', /\brent\b|landlord|nobroker|nestaway|house owner/i, { expense: 'housing', confidence: 0.8 }),
    rule('housing', /maintenance|society|property tax|housing|brokerage/i, { expense: 'housing', confidence: 0.75 }),
    rule('utilities', /electricity|bescom|msedcl|tneb|tata power|adani electric|water bill|\bgas\b|lpg|indane|bharat ?gas|broadband|fibernet|\bjio\b|airtel|vodafone|\bvi ?(prepaid|postpaid)?\b|bsnl|recharge|\bdth\b|tata ?play|\bbbps\b|bill ?pay|postpaid|prepaid/i, { expense: 'utilities' }),
    rule('healthcare', /pharm|apollo|medplus|1mg|netmeds|hospital|clinic|diagnostic|\blab(s)?\b|doctor|dental|practo|medical|health/i, { expense: 'healthcare' }),
    rule('education', /school|college|universit|tuition|coursera|udemy|byju|unacademy|vedantu|exam fee|\bfees?\b|edtech|institute/i, { expense: 'education', confidence: 0.8 }),
    rule('entertainment', /netflix|spotify|prime video|hotstar|disney|youtube (premium|music)|bookmyshow|\bpvr\b|\binox\b|steam|playstation|sonyliv|zee5|apple\.com\/bill|google play|gaming/i, { expense: 'entertainment' }),
    rule('food', /swiggy|zomato|restaurant|\bcafe\b|coffee|pizza|domino|\bkfc\b|mcdonald|burger|dining|bakery|starbucks|eatery|dhaba|biryani|barbeque|food|bigbasket|blinkit|zepto|instamart|grofer|d-?mart|grocer|supermarket|reliance fresh|more retail|nature.?s basket|kirana|milk|vegetable|fruits/i, { expense: 'food' }),
    rule('transport', /\buber\b|\bola\b|rapido|metro|irctc|redbus|railway|petrol|fuel|diesel|hpcl|bpcl|iocl|indian ?oil|shell|fastag|\btoll\b|parking|\bcab\b|makemytrip|goibibo|cleartrip|indigo|air india|vistara|airline|flight|\boyo\b|airbnb|booking\.com/i, { expense: 'transport' }),
    rule('shopping', /amazon|flipkart|myntra|ajio|nykaa|meesho|snapdeal|decathlon|ikea|croma|reliance digital|lifestyle|pantaloons|westside|shoppers stop|tata ?cliq|\bpos\b|\bshop(ping)?\b|retail|store|mart\b|mall/i, { expense: 'shopping', confidence: 0.75 }),
    rule('cash', /\batm\b|\bnwd\b|cash (wdl|withdrawal)/i, { expense: 'other_expense', confidence: 0.8, note: 'Cash withdrawal' }),
];

// Returns { category, entryType, confidence, note, ruleName } or null.
//   direction: 'debit' | 'credit'
const applyRules = (text, direction) => {
    const s = String(text || '');
    for (const r of RULES) {
        if (!r.test.test(s)) continue;
        if (r.kind === 'transfer') {
            return { entryType: 'transfer', category: direction === 'credit' ? 'other_income' : 'other_expense', confidence: r.confidence, note: r.note, ruleName: r.name };
        }
        if (r.kind === 'refund') {
            if (direction !== 'credit') continue; // a debit that says "refund" is not a refund *received*
            return { entryType: 'refund', category: null, confidence: r.confidence, note: r.note, ruleName: r.name };
        }
        if (direction === 'debit' && r.expense) {
            return { entryType: 'expense', category: r.expense, confidence: r.confidence, note: r.note, ruleName: r.name };
        }
        if (direction === 'credit' && r.income) {
            return { entryType: 'income', category: r.income, confidence: r.confidence, note: r.note, ruleName: r.name };
        }
        // A CREDIT that matches an expense-style rule (e.g. "AMAZON PAY") is most
        // likely money back from a shop, not income -> a refund candidate, for review.
        if (direction === 'credit' && r.expense && !['loan-emi', 'bank-charges'].includes(r.name)) {
            return { entryType: 'refund', category: r.expense, confidence: 0.55, note: `Credit from a ${r.expense} merchant — probably a refund`, ruleName: r.name };
        }
    }
    return null;
};

module.exports = { applyRules, RULES };
