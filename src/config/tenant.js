const { AsyncLocalStorage } = require('async_hooks');
const mongoose = require('mongoose');

// Two isolated datastores share one codebase:
//   live — real accounts (the default database in MONGO_URI)
//   demo — the public demo logins, in a separate database, so nothing a
//          visitor does can ever touch real data (and vice versa).
//
// The tenant for a request is decided once (authenticate / login) and carried
// through AsyncLocalStorage, so services keep importing `Transaction`, `User`
// etc. exactly as before — the exported models are thin proxies that resolve
// to the live or demo model of whichever tenant the current request belongs to.

const LIVE = 'live';
const DEMO = 'demo';

const storage = new AsyncLocalStorage();

// The store holds { tenant, userId, unscoped }.
//   userId   — who the current request belongs to. Ownership-scoped models
//              (Transaction, Budget) automatically only see this user's rows.
//   unscoped — explicit opt-out for system jobs that must see everyone's rows
//              (admin platform stats, the rollup job). See runUnscoped().
const currentTenant = () => storage.getStore()?.tenant || LIVE;
const isDemoTenant = () => currentTenant() === DEMO;
const currentUserId = () => storage.getStore()?.userId || null;

const runWithTenant = (tenant, fn, userId = null) => storage.run({ tenant, userId, unscoped: false }, fn);

// Runs fn with ownership scoping switched off (still inside the same tenant).
const runUnscoped = (fn) => storage.run({ tenant: currentTenant(), userId: null, unscoped: true }, fn);

// The filter ownership-scoped models apply, or null when none applies:
//   - demo tenant: one shared sandbox ledger by design (decisions.md #27)
//   - no user in context (seed scripts, cron jobs) or explicitly unscoped
const ownerScopeUserId = () => {
    const store = storage.getStore();
    if (!store || store.unscoped || store.tenant === DEMO || !store.userId) return null;
    return store.userId;
};

// A short string that identifies "whose data is this?" — used to key caches so
// one user's cached response can never be served to another user.
const cacheScope = () => {
    const tenant = currentTenant();
    if (tenant === DEMO) return DEMO;
    const store = storage.getStore();
    return store?.userId ? `${LIVE}:${store.userId}` : `${LIVE}:system`;
};

let demoConnection = null;

// Same cluster, different database by default (free Atlas tiers allow it);
// set DEMO_MONGO_URI to put the demo data on a different cluster entirely.
const getDemoConnection = () => {
    if (demoConnection) return demoConnection;

    if (process.env.DEMO_MONGO_URI) {
        demoConnection = mongoose.createConnection(process.env.DEMO_MONGO_URI);
    } else {
        const demoName = process.env.DEMO_DB_NAME || 'arthagrid-demo';
        demoConnection = mongoose.connection.useDb(demoName, { useCache: true });
    }
    return demoConnection;
};

const connectionFor = (tenant) => (tenant === DEMO ? getDemoConnection() : mongoose.connection);

// Registers `schema` as model `name` on both databases and returns a proxy
// that routes every static call / `new Model()` to the right one.
const tenantModel = (name, schema) => {
    const perTenant = {};
    const resolve = () => {
        const tenant = currentTenant();
        if (!perTenant[tenant]) {
            const conn = connectionFor(tenant);
            perTenant[tenant] = conn.models[name] || conn.model(name, schema);
        }
        return perTenant[tenant];
    };

    return new Proxy(function TenantModel() {}, {
        get(_, prop) {
            const model = resolve();
            const value = model[prop];
            return typeof value === 'function' && prop !== 'prototype' ? value.bind(model) : value;
        },
        construct(_, args) {
            const Model = resolve();
            return new Model(...args);
        },
        has: (_, prop) => prop in resolve(),
    });
};

module.exports = {
    LIVE,
    DEMO,
    currentTenant,
    currentUserId,
    isDemoTenant,
    runWithTenant,
    runUnscoped,
    ownerScopeUserId,
    cacheScope,
    getDemoConnection,
    tenantModel,
};
