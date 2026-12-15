// Bank "adapters": small data entries, not code forks. Each says how to
// recognise a bank in the statement text and (optionally) adds the column
// names that bank uses. The generic extractor already knows the common names,
// so adding a bank = adding one entry here. Unknown banks still work through
// the generic path and the fallback strategy.
const BANKS = [
    { name: 'HDFC Bank', match: /hdfc\s*bank/i, headers: { description: ['narration'], debit: ['withdrawal amt'], credit: ['deposit amt'], reference: ['chq ref no'], balance: ['closing balance'] } },
    { name: 'State Bank of India', match: /state\s*bank\s*of\s*india|\bsbi\b/i, headers: { date: ['txn date'], reference: ['ref no cheque no'], description: ['description'] } },
    { name: 'ICICI Bank', match: /icici\s*bank/i, headers: { description: ['transaction remarks'], debit: ['withdrawal amount inr'], credit: ['deposit amount inr'], balance: ['balance inr'] } },
    { name: 'Axis Bank', match: /axis\s*bank/i, headers: { description: ['particulars'], reference: ['chq no'] } },
    { name: 'Kotak Mahindra Bank', match: /kotak/i, headers: { description: ['narration'] } },
    { name: 'Punjab National Bank', match: /punjab\s*national|\bpnb\b/i, headers: {} },
    { name: 'Bank of Baroda', match: /bank\s*of\s*baroda/i, headers: {} },
    { name: 'Yes Bank', match: /yes\s*bank/i, headers: {} },
    { name: 'IDFC FIRST Bank', match: /idfc/i, headers: {} },
    { name: 'IndusInd Bank', match: /indusind/i, headers: {} },
    { name: 'Canara Bank', match: /canara/i, headers: {} },
    { name: 'Union Bank of India', match: /union\s*bank/i, headers: {} },
];

const detectBank = (text) => BANKS.find((b) => b.match.test(text)) || null;

module.exports = { BANKS, detectBank };
