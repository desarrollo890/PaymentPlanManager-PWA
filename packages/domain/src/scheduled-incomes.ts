import { live } from './portfolio.ts';
import type { Portfolio } from './portfolio.ts';
export const scheduledIncomeLabel = { aguinaldo: 'Aguinaldo', workSavings: 'Fondo de ahorro laboral' } as const;
export function scheduledIncomeRows(p: Portfolio, today: string) {
  return live(p.scheduledIncomes).map(r => {
    const entry = r.value.cashEntryId ? live(p.cashEntries).find(e => e.id === r.value.cashEntryId) : undefined;
    return { ...r, entry, date: entry?.value.date ?? r.value.date, amountCents: entry?.value.amountCents ?? r.value.amountCents,
      status: entry ? 'received' : r.value.cancelled ? 'cancelled' : r.value.date < today ? 'overdue' : r.value.confirmed ? 'confirmed' : 'estimated' };
  }).sort((a, b) => a.date.localeCompare(b.date));
}
export function isScheduledDeposit(p: Portfolio, id: string) {
  return live(p.scheduledIncomes).some(s => s.value.cashEntryId === id);
}
