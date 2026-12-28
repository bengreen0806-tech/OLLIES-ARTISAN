# Online ordering

This covers website pre-orders and new bread subscription signups. Existing subscriptions keep billing in Square either way.

| What | Where |
|---|---|
| Open or paused | Supabase secret `ORDERING` (Dashboard → Edge Functions → Secrets). Only `open` is open; anything else, or no value, is paused. |
| Popup message (optional) | Supabase secret `ORDERING_MESSAGE` |
| Order dates | `SCHEDULE` in `supabase/functions/_shared/schedule.ts` |

## Pause

Set `ORDERING` to `paused`. No deploy is needed. New orders are refused at once, and unpaid checkout pages are closed within about a minute.

## Add dates

Add one line per date to `SCHEDULE`. All times are Pacific.

| Field | Meaning |
|---|---|
| `date` | `YYYY-MM-DD` |
| `type` | `market` (pick-up) or `delivery` |
| `window` | Shown to customers |
| `cutoff` | `YYYY-MM-DDTHH:MM`; the date disappears at this moment |

Then deploy every function that reads the list:

```sh
npx supabase functions deploy catalog checkout subscribe close-links square-webhook
```

A line with a mistyped date or cutoff is ignored. The terms page says orders close at 12 noon the day before, so update it if you use a different cutoff.

While the list has no `market` date, the open wording switches to home delivery on its own (see `DELIVERY_ONLY` in `site.js`).

## Open

1. Add the dates and deploy (above).
2. Set `ORDERING` to `open`.
3. Load the farmers market page and check the dates.

When every cutoff has passed, the site behaves as paused, including new subscription signups.

## Example

Open for a Saturday market and a Sunday delivery (made-up dates):

```ts
export const SCHEDULE: Slot[] = [
  { date: '2027-01-09', type: 'market', window: '8am–12pm', cutoff: '2027-01-08T08:00' },
  { date: '2027-01-10', type: 'delivery', window: '8am–1pm', cutoff: '2027-01-09T08:00' }
];
```

## One-time setup: closing old checkout pages

This is already set up on the live project. Repeat it only for a new Supabase project.
A Square checkout page stays payable after it is opened. The `close-links` function deletes unpaid website checkout links once their order is no longer allowed.

1. Set a long random value as the `CRON_SECRET` function secret.
2. In the Supabase SQL Editor, store the same value: `select vault.create_secret('<value>', 'cron_secret');`
3. `npx supabase functions deploy close-links`
4. Run `supabase/migrations/20261223090000_close_links_cron.sql`.

Square can't guarantee that closing a link stops a payment already being processed. If that happens with a pre-order, the order email to you starts with `CHECK`.
