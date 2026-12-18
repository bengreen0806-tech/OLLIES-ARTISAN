// The one place to edit order dates. type: 'market' = Napa Farmers Market pick-up,
// 'delivery' = home delivery (the cart asks for the address). Past dates drop off automatically.
export const SCHEDULE: { date: string; type: 'market' | 'delivery' }[] = [
  { date: '2026-12-22', type: 'market' },
  { date: '2026-12-24', type: 'delivery' }
];

// Orders must be placed at least 24 hours ahead: they close at this hour (Pacific time, 24h) on the day before,
// which is 24 hours before the 8am market start.
export const CUTOFF_HOUR = 8;

const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Dates still open for orders: strictly after tomorrow, or tomorrow if it is before the cutoff hour now.
export const upcoming = () => {
  const now = new Date();
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(now));
  const tomorrow = addDays(today, 1);
  return SCHEDULE
    .filter(s => s.date > tomorrow || (s.date === tomorrow && hour < CUTOFF_HOUR))
    .sort((a, b) => a.date.localeCompare(b.date));
};
