// The one source of truth for online ordering status and order dates. See ORDERING.md.
//
// Switch: the Supabase secret ORDERING. Ordering is open only when it is exactly "open"; anything else,
// including unset, is paused. ORDERING_MESSAGE optionally replaces the default text in the paused popup.
export type Slot = {
  date: string;                 // 'YYYY-MM-DD'
  type: 'market' | 'delivery';  // Napa Farmers Market pick-up, or home delivery (the cart asks for the address)
  window: string;               // shown to customers
  cutoff: string;               // orders close at this moment, Pacific time: 'YYYY-MM-DDTHH:MM'
};

export const SCHEDULE: Slot[] = [
  { date: '2026-12-29', type: 'delivery', window: '8am–1pm', cutoff: '2026-12-28T12:00' },
  { date: '2027-01-05', type: 'delivery', window: '8am–1pm', cutoff: '2027-01-04T12:00' }
];

const pacific = (at: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(at).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

// A mistyped entry is left out rather than guessed at.
const valid = (s: Slot) => /^\d{4}-\d{2}-\d{2}$/.test(s.date) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s.cutoff) &&
  s.cutoff.slice(0, 10) <= s.date && ['market', 'delivery'].includes(s.type) && Boolean(s.window);

export const beforeCutoff = (s: Slot, at = new Date()) => pacific(at) < s.cutoff;

export const switchedOn = () => (Deno.env.get('ORDERING') ?? '').trim().toLowerCase() === 'open';

// What the site may sell right now. With no date left to order for, ordering counts as paused.
export function orderingState(at = new Date()) {
  const schedule = switchedOn()
    ? SCHEDULE.filter(s => valid(s) && beforeCutoff(s, at)).sort((a, b) => a.date.localeCompare(b.date))
    : [];
  return { ordering: schedule.length > 0, schedule, message: (Deno.env.get('ORDERING_MESSAGE') ?? '').trim().slice(0, 300) };
}
