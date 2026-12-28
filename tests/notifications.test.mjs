import { registerHooks } from 'node:module';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const state = {
  orders: new Map(),
  claims: new Map(),
  inquiries: new Map(),
  messages: [],
  delivered: new Map(),
  failRecipient: null,
  failMark: false,
  now: 0
};
const mockLib = `
  export const OWNER = 'owner@example.test';
  export const cors = {};
  export const json = (body, status = 200) => Response.json(body, { status });
  export const serve = handler => { globalThis.testSubmit = handler; };
  export const isAllowedOrigin = origin => origin === 'https://example.test';
  export const db = () => globalThis.testDb();
  export const sendMail = message => globalThis.testSendMail(message);
  export const rateLimited = async () => globalThis.testLimited === true;
`;
const mockSquare = `
  export const square = async path => {
    const id = path.split('/').pop();
    const order = globalThis.testOrders.get(id);
    if (!order) throw new Error('Unexpected Square request');
    return { order };
  };
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../_shared/lib.ts') {
      return { url: `data:text/javascript,${encodeURIComponent(mockLib)}`, shortCircuit: true };
    }
    if (specifier === '../_shared/square.ts') {
      return { url: `data:text/javascript,${encodeURIComponent(mockSquare)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
});

globalThis.testOrders = state.orders;
globalThis.testSendMail = async message => {
  if (state.failRecipient === message.to) throw new Error('Simulated mail failure');
  const previous = state.delivered.get(message.idempotencyKey);
  if (previous) {
    assert.deepEqual(message, previous);
    return;
  }
  if (message.idempotencyKey) state.delivered.set(message.idempotencyKey, message);
  state.messages.push(message);
};
globalThis.testDb = () => ({
  rpc(name, args) {
    assert.equal(name, 'claim_order_email');
    return { single: async () => {
      const key = `${args.p_order_id}:${args.p_recipient}`;
      let claim = state.claims.get(key);
      if (!claim) {
        claim = { message: JSON.parse(JSON.stringify(args.p_message)), firstAttempt: state.now };
        state.claims.set(key, claim);
      }
      if (claim.sent) return { data: { status: 'sent' }, error: null };
      if (state.now - claim.firstAttempt >= 23 * 60 * 60 * 1000) {
        return { data: { status: 'expired' }, error: null };
      }
      if (claim.claimedAt !== undefined && state.now - claim.claimedAt < 90_000) {
        return { data: { status: 'busy' }, error: null };
      }
      claim.claimedAt = state.now;
      claim.id = randomUUID();
      return { data: { status: 'claimed', claim_id: claim.id, message: claim.message }, error: null };
    } };
  },
  from(table) {
    if (table === 'order_email_settings') {
      return { select: () => ({ eq: () => ({ single: async () => ({
        data: { enabled_after: '2026-01-01T00:00:00Z' }, error: null
      }) }) }) };
    }
    if (table === 'order_email_notifications') {
      return {
        update: () => ({ eq: (_, orderId) => ({ eq: (_, recipient) => ({ eq: (_, claimId) => ({
          select: () => ({ maybeSingle: async () => {
            if (state.failMark) return { error: new Error('Simulated database failure') };
            const claim = state.claims.get(`${orderId}:${recipient}`);
            if (claim.id !== claimId) return { data: null, error: null };
            claim.sent = true;
            return { data: { square_order_id: orderId }, error: null };
          } })
        }) }) }) })
      };
    }
    if (table === 'inquiries') {
      return {
        insert: async row => {
          if (state.inquiries.has(row.submission_id)) return { error: { code: '23505' } };
          state.inquiries.set(row.submission_id, row);
          return { error: null };
        },
        select: () => ({ eq: (_, id) => ({ single: async () => ({
          data: state.inquiries.get(id), error: null
        }) }) }),
        update: values => ({ eq: async (_, id) => {
          Object.assign(state.inquiries.get(id), values);
          return { error: null };
        } })
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  }
});
globalThis.Deno = {
  env: { get: key => ({
    SQUARE_WEBHOOK_SIGNATURE_KEY: 'test-secret',
    SQUARE_WEBHOOK_URL: 'https://example.test/webhook',
    ORDERING: process.env.TEST_ORDERING
  })[key] },
  serve: handler => { globalThis.testWebhook = handler; }
};

await import('../supabase/functions/square-webhook/index.ts');
await import('../supabase/functions/submit/index.ts');
const { SCHEDULE } = await import('../supabase/functions/_shared/schedule.ts');

beforeEach(() => {
  state.orders.clear();
  state.claims.clear();
  state.inquiries.clear();
  state.messages.length = 0;
  state.delivered.clear();
  state.failRecipient = null;
  state.failMark = false;
  state.now = 0;
});

function order(id, fulfillment = 'pickup', createdAt = '2026-02-01T00:00:00Z') {
  state.orders.set(id, {
    id, created_at: createdAt, metadata: { fulfillment, pickup: '2026-02-03' },
    line_items: [{ quantity: '2', name: 'Sourdough', total_money: { amount: 2000 } }]
  });
}

async function webhook(id, status = 'COMPLETED', paymentFields = {}) {
  const body = JSON.stringify({
    type: 'payment.updated',
    data: { object: { payment: {
      order_id: id, status, buyer_email_address: 'buyer@example.test',
      created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-01T00:00:01Z',
      total_money: { amount: 2000 }, ...paymentFields
    } } }
  });
  const signature = createHmac('sha256', 'test-secret')
    .update('https://example.test/webhook' + body).digest('base64');
  return globalThis.testWebhook(new Request('https://example.test/webhook', {
    method: 'POST', headers: { 'x-square-hmacsha256-signature': signature }, body
  }));
}

function inquiry(type, submissionId = randomUUID()) {
  return {
    type, submissionId, name: 'Test Customer', email: 'buyer@example.test',
    date: '2026-02-03', guests: '12', message: 'A new event inquiry'
  };
}

async function submit(data, origin = 'https://example.test') {
  return globalThis.testSubmit(new Request('https://example.test/submit', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(data)
  }));
}

test('new paid pickup, delivery and market subscription email owner and customer once', async () => {
  for (const fulfillment of ['pickup', 'delivery', 'market']) {
    order(fulfillment, fulfillment);
    assert.equal((await webhook(fulfillment)).status, 200);
    assert.equal((await webhook(fulfillment)).status, 200);
  }
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 3);
  assert.equal(state.messages.filter(m => m.to === 'buyer@example.test').length, 3);
  assert.match(state.messages[0].subject, /New order: Market pick-up/);
  assert.match(state.messages[0].text, /2 × Sourdough/);
  assert.match(state.messages[2].subject, /New order: Delivery/);
});

test('a pre-order paid after its cutoff or while paused is flagged to the owner', async () => {
  SCHEDULE.push({ date: '2026-02-03', type: 'market', window: '8am–12pm', cutoff: '2026-02-02T08:00' });
  process.env.TEST_ORDERING = 'open';
  order('on-time');
  order('late');
  await webhook('on-time');
  await webhook('late', 'COMPLETED', { created_at: '2026-02-02T17:00:00Z' });
  process.env.TEST_ORDERING = 'paused';
  order('while-paused');
  await webhook('while-paused');
  const [onTime, late, paused] = state.messages.filter(m => m.to === 'owner@example.test').map(m => m.subject);
  assert.doesNotMatch(onTime, /CHECK/);
  assert.match(late, /^CHECK/);
  assert.match(paused, /^CHECK/);
});

test('old, unpaid and non-website orders do not send email', async () => {
  order('old', 'pickup', '2025-12-01T00:00:00Z');
  order('unpaid');
  order('pos', 'unrelated');
  assert.equal((await webhook('old', 'COMPLETED', {
    created_at: '2025-12-01T00:00:00Z', updated_at: '2025-12-01T00:00:01Z'
  })).status, 200);
  assert.equal((await webhook('unpaid', 'PENDING')).status, 200);
  assert.equal((await webhook('pos')).status, 200);
  assert.equal(state.messages.length, 0);
});

test('a checkout started before activation is emailed when payment starts afterward', async () => {
  order('old-checkout', 'delivery', '2025-12-01T00:00:00Z');
  assert.equal((await webhook('old-checkout')).status, 200);
  assert.equal((await webhook('old-checkout')).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
});

test('card payments use capture time when they span the activation cutoff', async () => {
  order('recent-capture', 'pickup', '2025-12-01T00:00:00Z');
  order('old-capture', 'pickup', '2025-12-01T00:00:00Z');
  const payment = { created_at: '2025-12-01T00:00:00Z', updated_at: '2026-02-01T00:00:01Z' };
  assert.equal((await webhook('recent-capture', 'COMPLETED', {
    ...payment, card_details: { card_payment_timeline: { captured_at: '2026-02-01T00:00:00Z' } }
  })).status, 200);
  assert.equal((await webhook('old-capture', 'COMPLETED', {
    ...payment, card_details: { card_payment_timeline: { captured_at: '2025-12-01T00:00:01Z' } }
  })).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
});

test('an old payment without a reliable completion time is held for review', async () => {
  order('ambiguous', 'pickup', '2025-12-01T00:00:00Z');
  assert.equal((await webhook('ambiguous', 'COMPLETED', {
    created_at: '2025-12-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z'
  })).status, 500);
  assert.equal(state.messages.length, 0);
});

test('a failed customer confirmation retries without re-emailing the owner', async () => {
  order('retry');
  state.failRecipient = 'buyer@example.test';
  assert.equal((await webhook('retry')).status, 500);
  state.failRecipient = null;
  state.now += 90_000;
  assert.equal((await webhook('retry')).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
  assert.equal(state.messages.filter(m => m.to === 'buyer@example.test').length, 1);
});

test('a failed owner email can be retried', async () => {
  order('retry-owner');
  state.failRecipient = 'owner@example.test';
  assert.equal((await webhook('retry-owner')).status, 500);
  state.failRecipient = null;
  state.now += 90_000;
  assert.equal((await webhook('retry-owner')).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
  assert.equal(state.messages.filter(m => m.to === 'buyer@example.test').length, 1);
});

test('concurrent webhook deliveries send one owner email and one confirmation', async () => {
  order('concurrent');
  const responses = await Promise.all([webhook('concurrent'), webhook('concurrent')]);
  assert.ok(responses.some(r => r.status === 200));
  assert.ok(responses.every(r => r.status === 200 || r.status === 500));
  assert.equal((await webhook('concurrent')).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
  assert.equal(state.messages.filter(m => m.to === 'buyer@example.test').length, 1);
});

test('a crashed notification is reclaimed with its original payload after the lease', async () => {
  order('crash');
  state.failMark = true;
  assert.equal((await webhook('crash')).status, 500);
  assert.equal((await webhook('crash')).status, 500);
  state.failMark = false;
  state.orders.get('crash').line_items[0].name = 'Changed item';
  state.now += 90_000;
  assert.equal((await webhook('crash')).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
  assert.match(state.messages[0].text, /Sourdough/);
});

test('an unfinished email is not resent after the safe retry window', async () => {
  order('expired');
  state.failMark = true;
  assert.equal((await webhook('expired')).status, 500);
  state.failMark = false;
  state.now += 23 * 60 * 60 * 1000;
  assert.equal((await webhook('expired')).status, 500);
  assert.equal(state.messages.length, 1);
});

test('new inquiries from both forms email once and duplicate submissions are ignored', async () => {
  for (const type of ['Pizza pop-up inquiry', 'Special event inquiry']) {
    const data = inquiry(type);
    assert.equal((await submit(data)).status, 200);
    assert.equal((await submit(data)).status, 200);
  }
  assert.equal(state.inquiries.size, 2);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 2);
  assert.equal(state.messages.filter(m => m.to === 'buyer@example.test').length, 2);
  assert.match(state.messages[0].subject, /New Pizza pop-up inquiry/);
  assert.match(state.messages[2].subject, /New Special event inquiry/);
});

test('invalid inquiries and requests from other browser origins are not emailed', async () => {
  assert.equal((await submit(inquiry('Special event inquiry'), 'https://other.example')).status, 403);
  assert.equal((await submit({ ...inquiry('Pizza pop-up inquiry'), message: '' })).status, 400);
  assert.equal(state.inquiries.size, 0);
  assert.equal(state.messages.length, 0);
});

test('bot, rate-limited and unverified inquiries send nothing', async () => {
  const data = inquiry('Special event inquiry');
  assert.equal((await submit({ ...data, nickname: 'bot' })).status, 200);
  globalThis.testLimited = true;
  assert.equal((await submit(data)).status, 429);
  globalThis.testLimited = false;
  const get = Deno.env.get;
  Deno.env.get = key => key.startsWith('TURNSTILE_') ? 'test' : get(key);
  assert.equal((await submit(data)).status, 403);
  Deno.env.get = get;
  assert.equal(state.messages.length, 0);
  assert.equal(state.inquiries.size, 0);
});

test('links are not repeated back to the address typed into the form', async () => {
  await submit({ ...inquiry('Special event inquiry'), message: 'Pay at https://bad.example/x or evil.com/pay today' });
  const reply = state.messages.find(m => m.to === 'buyer@example.test').text;
  assert.doesNotMatch(reply, /bad\.example|evil\.com/);
  assert.match(reply, /link removed/);
});

test('older site forms without an inquiry ID remain compatible', async () => {
  const { submissionId: _, ...data } = inquiry('Special event inquiry');
  assert.equal((await submit(data)).status, 200);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
});

test('a failed inquiry notification is saved and reported, including on retry', async () => {
  const data = inquiry('Special event inquiry');
  state.failRecipient = 'owner@example.test';
  assert.equal((await submit(data)).status, 503);
  state.failRecipient = null;
  assert.equal((await submit(data)).status, 503);
  assert.equal(state.inquiries.size, 1);
  assert.equal(state.messages.length, 0);
});

test('the site form retries a lost response without sending a second inquiry', async () => {
  const code = await readFile(new URL('../form.js', import.meta.url), 'utf8');
  const requests = [];
  let handler;
  const fields = [
    { name: 'name', value: 'Test Customer' },
    { name: 'email', value: 'buyer@example.test' },
    { name: 'message', value: 'Test event' }
  ];
  const status = {};
  const button = {};
  const form = {
    dataset: { mailto: 'Special event inquiry' }, elements: fields,
    querySelector: selector => selector === '.form-status' ? status : button,
    addEventListener: (_, fn) => { handler = fn; },
    reset() {}
  };
  vm.runInNewContext(code, {
    document: { querySelectorAll: () => [form] },
    crypto: { randomUUID },
    fetch: async (_, options) => {
      requests.push(JSON.parse(options.body));
      const response = await submit(requests.at(-1));
      if (requests.length === 1) throw new Error('network error');
      return response;
    }
  });
  await handler({ preventDefault() {} });
  await handler({ preventDefault() {} });
  assert.equal(requests[0].submissionId, requests[1].submissionId);
  assert.equal(form.dataset.submissionId, undefined);
  assert.match(status.textContent, /got your inquiry/);
  assert.equal(state.messages.filter(m => m.to === 'owner@example.test').length, 1);
  assert.equal(state.inquiries.size, 1);
});
