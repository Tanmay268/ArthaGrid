// Checks your Gemini setup with REAL calls (uses a few free-tier requests):
//   npm run ai:check
// 1) lists the models your key can use  2) tries plain text, structured JSON and a tool call
// with the model in GEMINI_MODEL.
require('dotenv').config();
const { z } = require('zod');
const { aiStatus, createProvider } = require('../src/modules/ai/providers/provider.factory');

(async () => {
    const status = aiStatus();
    if (!status.enabled) {
        console.log(`AI is off: ${status.reason}.`);
        console.log('Set GEMINI_API_KEY (free key from https://aistudio.google.com/apikey) and GEMINI_MODEL in .env.');
        process.exit(1);
    }
    const p = createProvider(process.env, { rpm: 4 });
    const models = await p.listModels().catch((e) => { console.log('Could not list models:', e.code || e.message); return []; });
    const usable = models.filter((m) => m.methods.includes('generateContent'));
    console.log(`Models that support generateContent (${usable.length}):`);
    usable.forEach((m) => console.log('  ', m.name));
    console.log(`\nTesting GEMINI_MODEL = ${p.model}`);

    const t = await p.generateText({ messages: [{ role: 'user', text: 'Reply with the single word: ready' }], maxOutputTokens: 20 });
    console.log('text      ->', t.text, t.usage);
    const s = await p.generateStructured({
        messages: [{ role: 'user', text: 'Category of the merchant "Swiggy"? Choose from food, transport, shopping.' }],
        schema: z.object({ category: z.enum(['food', 'transport', 'shopping']) }),
    });
    console.log('structured->', s.data);
    const c = await p.generateWithTools({
        messages: [{ role: 'user', text: 'What is my total spending between 2026-01-01 and 2026-01-31?' }],
        tools: [{ name: 'get_financial_summary', description: 'Totals for a date range',
            inputSchema: z.object({ startDate: z.string(), endDate: z.string() }) }],
    });
    console.log('tool call ->', JSON.stringify(c.toolCalls));
})().catch((e) => { console.error('FAILED:', e.code || '', e.message); process.exit(1); });
