// The one place to edit order dates. type: 'market' = Napa Farmers Market pick-up,
// 'delivery' = home delivery (Square asks for the address at checkout). Past dates drop off automatically.
export const SCHEDULE: { date: string; type: 'market' | 'delivery' }[] = [
  { date: '2026-12-12', type: 'delivery' },
  { date: '2026-12-15', type: 'market' }
];

// Dates after today (Pacific time), so orders always have at least a day of prep.
export const upcoming = () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  return SCHEDULE.filter(s => s.date > today).sort((a, b) => a.date.localeCompare(b.date));
};
