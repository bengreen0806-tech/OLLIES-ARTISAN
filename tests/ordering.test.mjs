import { registerHooks } from 'node:module';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const env = {};
const calls = [];
let respond;
const mockLib = `
  export const cors = {};
  export const json = (body, status = 200) => Response.json(body, { status });
  export const serve = handler => { globalThis.testHandler = handler; };
  export const isAllowedOrigin = origin => origin === 'https://example.test';
  export const rateLimited = async () => false;
`;
const mockSquare = `
  export const LOCATION_ID = () => 'loc';
  export const square = (path, init) => globalThis.testSquare(path, init);
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const mock = { '../_shared/lib.ts': mockLib, '../_shared/square.ts': mockSquare, './square.ts': mockSquare }[specifier];
    return mock ? { url: `data:text/javascript,${encodeURIComponent(mock)}`, shortCircuit: true } : nextResolve(specifier, context);
  }
});
globalThis.Deno = { env: { get: key => env[key] }, serve: handler => { globalThis.testHandler = handler; } };
globalThis.testSquare = async (path, init) => { calls.push({ path, init }); return respond(path, init); };

const load = async path => { await import(path); return globalThis.testHandler; };
const catalog = await load('../supabase/functions/catalog/index.ts');
const checkout = await load('../supabase/functions/checkout/index.ts');
const subscribe = await load('../supabase/functions/subscribe/index.ts');
const closeLinks = await load('../supabase/functions/close-links/index.ts');
const { SCHEDULE, orderingState } = await import('../supabase/functions/_shared/schedule.ts');

const future = { date: '2099-01-10', type: 'market', window: '8am–12pm', cutoff: '2099-01-09T08:00' };
const expired = { date: '2020-01-10', type: 'market', window: '8am–12pm', cutoff: '2020-01-09T08:00' };
const dates = (...list) => SCHEDULE.splice(0, SCHEDULE.length, ...list);

const post = (handler, body, headers) => handler(new Request('https://example.test/fn', {
  method: 'POST', headers, body: JSON.stringify(body)
}));
const status = async () => (await catalog(new Request('https://example.test/catalog?status'))).json();
const order = (pickup = future.date) => ({ lines: [{ id: 'V1', qty: 2 }], pickup, returnUrl: 'https://example.test/preorder.html' });

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  calls.length = 0;
  dates(future);
  respond = path => {
    if (path.startsWith('/v2/catalog/list?')) return { objects: [
      { type: 'CATEGORY', id: 'C1', category_data: { name: 'Website Shop' } },
      { type: 'ITEM', id: 'I1', item_data: { categories: [{ id: 'C1' }], variations: [
        { id: 'V1', item_variation_data: { price_money: { amount: 900 }, track_inventory: true } }
      ] } },
      { type: 'ITEM', id: 'I2', item_data: { variations: [{ id: 'HIDDEN', item_variation_data: { price_money: { amount: 900 } } }] } }
    ] };
    if (path === '/v2/inventory/counts/batch-retrieve') return { counts: [{ catalog_object_id: 'V1', quantity: '5' }] };
    if (path === '/v2/online-checkout/payment-links') return { payment_link: { url: 'https://square.test/pay' } };
    throw new Error(`Unexpected Square request ${path}`);
  };
});

test('ordering is paused unless the switch is exactly "open"', async () => {
  for (const value of [undefined, '', 'closed', 'paused', 'yes']) {
    env.ORDERING = value;
    assert.deepEqual(await status(), { ok: true, ordering: false, schedule: [], message: '' });
    assert.equal((await post(checkout, order())).status, 503);
    assert.equal((await post(subscribe, {})).status, 503);
  }
  assert.equal(calls.length, 0);
});

test('open with a future date takes orders for listed dates only', async () => {
  env.ORDERING = 'open';
  assert.deepEqual((await status()).schedule, [future]);
  const res = await post(checkout, order());
  assert.deepEqual(await res.json(), { ok: true, url: 'https://square.test/pay' });
  assert.equal((await post(checkout, order('2099-01-11'))).status, 400);
  assert.equal((await post(checkout, { ...order(), type: 'delivery' })).status, 400);
});

test('checkout only sells shop items in stock, totalled across repeated lines', async () => {
  env.ORDERING = 'open';
  for (const lines of [[{ id: 'HIDDEN', qty: 1 }], [{ id: 'V1', qty: 6 }], [{ id: 'V1', qty: 3 }, { id: 'V1', qty: 3 }], [null]]) {
    assert.equal((await post(checkout, { ...order(), lines })).status, 400);
  }
  assert.equal(calls.some(c => c.path === '/v2/online-checkout/payment-links'), false);
});

test('checkout returns customers only to our site and reuses the request id', async () => {
  env.ORDERING = 'open';
  const requestId = '11111111-1111-4111-8111-111111111111';
  await post(checkout, { ...order(), requestId, returnUrl: 'https://attacker.test/x' });
  const { body } = calls.find(c => c.path === '/v2/online-checkout/payment-links').init;
  assert.equal(body.idempotency_key, requestId);
  assert.equal(body.checkout_options.redirect_url, 'https://www.olliespizzabakingco.com/preorder.html?order=thanks');
});

test('open with only expired dates behaves as paused', async () => {
  env.ORDERING = 'open';
  dates(expired);
  assert.equal((await status()).ordering, false);
  assert.equal((await post(checkout, order(expired.date))).status, 503);
  assert.equal((await post(subscribe, {})).status, 503);
  assert.equal(calls.length, 0);
});

test('a date closes at its cutoff in Pacific time', () => {
  env.ORDERING = 'open';
  dates({ date: '2027-07-10', type: 'market', window: '8am–12pm', cutoff: '2027-07-09T08:00' });
  assert.equal(orderingState(new Date('2027-07-09T14:59:00Z')).ordering, true);
  assert.equal(orderingState(new Date('2027-07-09T15:00:00Z')).ordering, false);
});

function linkFixtures(orders) {
  const deleted = [];
  respond = (path, init) => {
    if (path.startsWith('/v2/online-checkout/payment-links?')) return { payment_links: orders.map(o => ({ id: `link-${o.id}`, order_id: o.id })) };
    if (path === '/v2/orders/batch-retrieve') return { orders };
    if (path === '/v2/subscriptions/search') return { subscriptions: [{ phases: [{ order_template_id: 'template' }] }] };
    if (init?.method === 'DELETE') { deleted.push(path.split('/').pop()); return { cancelled_order_id: 'x' }; }
    throw new Error(`Unexpected Square request ${path}`);
  };
  return deleted;
}
const linkOrder = (id, metadata, extra = {}) => ({ id, state: 'DRAFT', metadata, ...extra });
const preorder = pickup => ({ fulfillment: 'pickup', pickup });
const orders = [
  linkOrder('listed', preorder(future.date)),
  linkOrder('stale', preorder(expired.date)),
  linkOrder('paid', preorder(expired.date), { state: 'OPEN', tenders: [{ id: 't' }] }),
  linkOrder('owner-made', {}),
  linkOrder('new-subscription', { fulfillment: 'market' }),
  linkOrder('template', { fulfillment: 'market' })
];
const run = () => post(closeLinks, {}, { 'x-cron-secret': 'cron' });

test('pausing closes every unpaid website link and nothing else', async () => {
  env.CRON_SECRET = 'cron';
  const deleted = linkFixtures(orders);
  assert.equal((await run()).status, 200);
  assert.deepEqual(deleted, ['link-listed', 'link-stale', 'link-new-subscription']);
});

test('while open only links past their cutoff are closed', async () => {
  env.CRON_SECRET = 'cron';
  env.ORDERING = 'open';
  const deleted = linkFixtures(orders);
  await run();
  assert.deepEqual(deleted, ['link-stale']);
});

test('close-links refuses callers without the cron secret', async () => {
  assert.equal((await run()).status, 401);
  env.CRON_SECRET = 'cron';
  assert.equal((await post(closeLinks, {}, { 'x-cron-secret': 'wrong' })).status, 401);
  assert.equal(calls.length, 0);
});
