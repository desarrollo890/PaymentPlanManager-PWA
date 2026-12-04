import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FinancialCommands } from '@paymentplan/application';
import { applyChanges, emptyPortfolio, cashBalance, financeView, payrollProjection, scheduledIncomeRows } from '@paymentplan/domain';
import type { Change } from '@paymentplan/domain';
import { portfolioFromRevisions } from '@paymentplan/application';
import { mergeRevisions } from '@paymentplan/sync';
import { assertOperation, operationVersion } from '@paymentplan/contracts';
import type { Operation } from '@paymentplan/contracts';

function harness() {
  let p = emptyPortfolio(), today = '2026-12-04';
  const h = { get p() { return p; }, get cmd() { return new FinancialCommands(p, { today, now: today + 'T12:00:00Z', newId: randomUUID }); }, setToday(d: string) { today = d; }, commit(c: Change[]) { p = applyChanges(p, c); } };
  h.commit(h.cmd.saveCashAccount({ name: 'Nómina', kind: 'debit', openingDate: '2026-01-01', openingCents: 10000, color: '#0067D8', archived: false }));
  const accountId = p.cashAccounts[0]!.id;
  h.commit(h.cmd.saveIncome({ income15Cents: 100000, incomeEndCents: 100000, expensesCents: 0, reserveCents: 0, payrollAccountId: accountId }));
  return { h, accountId, plan: { kind: 'aguinaldo' as const, date: '2026-12-20', amountCents: 500000, accountId, confirmed: false, cancelled: false, note: '' } };
}

test('annual and half-year forecasts keep anchored dates and never create actual money', () => {
  const { h, accountId, plan } = harness();
  h.commit(h.cmd.saveScheduledIncome(plan, undefined, 2));
  assert.deepEqual(h.p.scheduledIncomes.map(s => s.value.date), ['2026-12-20', '2027-12-20']);
  h.commit(h.cmd.saveScheduledIncome({ ...plan, kind: 'workSavings', date: '2026-08-31' }, undefined, 3));
  assert.deepEqual(h.p.scheduledIncomes.slice(2).map(s => s.value.date), ['2026-08-31', '2027-02-28', '2027-08-31']);
  assert.equal(cashBalance(h.p, accountId, '2027-12-31'), 10000);
  const view = financeView(h.p, '2026-12-04');
  assert(view.horizon >= '2027-12-20');
  assert.equal(view.budgets.find(b => b.payday === '2026-12-15')!.scheduledIncomeCents, 500000);
  const projected = payrollProjection(h.p, view)!;
  assert.equal(projected.events.find(e => e.label.startsWith('Aguinaldo'))!.date, '2026-12-20');
  assert.equal(projected.events.filter(e => e.label === 'Ingreso de nómina' && e.date === '2026-12-15')[0]!.amountCents, 100000);
});

test('receipt replaces forecast exactly once, stays separate from same-day payroll and can be corrected or undone', async () => {
  const { h, accountId, plan } = harness();
  h.commit(h.cmd.saveScheduledIncome({ ...plan, date: '2026-12-15' }));
  const id = h.p.scheduledIncomes[0]!.id;
  await assert.rejects(() => h.cmd.receiveScheduledIncome(id, '2026-12-15', 450000));
  h.setToday('2026-12-15');
  h.commit(await h.cmd.receiveScheduledIncome(id, '2026-12-15', 450000));
  assert.deepEqual(await h.cmd.receiveScheduledIncome(id, '2026-12-15', 450000), []);
  h.commit(await h.cmd.receivePayroll('2026-12-15', 100000));
  assert.equal(cashBalance(h.p, accountId, '2026-12-15'), 560000);
  let b = financeView(h.p, '2026-12-15').budgets.find(b => b.payday === '2026-12-15')!;
  assert.equal(b.incomeCents, 550000); assert.equal(b.receivedIncomeCents, 100000);
  const entryId = h.p.scheduledIncomes[0]!.value.cashEntryId!;
  assert.throws(() => h.cmd.voidExtension('cashEntry', entryId), /Ingresos programados/);
  h.commit(await h.cmd.receiveScheduledIncome(id, '2026-12-15', 460000, entryId));
  assert.equal(cashBalance(h.p, accountId, '2026-12-15'), 570000);
  h.commit(h.cmd.undoScheduledIncomeReceipt(id));
  assert.equal(cashBalance(h.p, accountId, '2026-12-15'), 110000);
  b = financeView(h.p, '2026-12-15').budgets.find(b => b.payday === '2026-12-15')!;
  assert.equal(b.scheduledIncomeCents, 500000);
});

test('overdue forecasts remain pending, cancellation removes them, and existing deposits can be linked without duplication', async () => {
  const { h, accountId, plan } = harness();
  h.commit(h.cmd.saveScheduledIncome({ ...plan, date: '2026-12-01' }));
  const id = h.p.scheduledIncomes[0]!.id;
  assert.equal(scheduledIncomeRows(h.p, '2026-12-04')[0]!.status, 'overdue');
  assert(!payrollProjection(h.p, financeView(h.p, '2026-12-04'))!.events.some(e => e.label.startsWith('Aguinaldo')));
  h.commit(h.cmd.saveScheduledIncome({ ...plan, cancelled: true }, id));
  assert.equal(financeView(h.p, '2026-12-04').budgets.find(b => b.payday === '2026-12-15')?.scheduledIncomeCents ?? 0, 0);
  h.commit(h.cmd.saveScheduledIncome({ ...plan, date: '2026-12-01' }, id));
  h.commit(h.cmd.saveCashEntry({ accountId, date: '2026-12-02', amountCents: 480000, kind: 'income', description: 'Depósito del trabajo', toAccountId: null, cardMovementId: null, categoryId: null }));
  const entryId = h.p.cashEntries[0]!.id;
  h.commit(await h.cmd.receiveScheduledIncome(id, '2026-12-04', 500000, entryId));
  assert.equal(h.p.cashEntries.length, 1); assert.equal(cashBalance(h.p, accountId, '2026-12-04'), 490000);
  assert.equal(scheduledIncomeRows(h.p, '2026-12-04')[0]!.amountCents, 480000);
});

test('versioned synchronization preserves programmed incomes and requires review for concurrent financial corrections', async () => {
  const { h, plan } = harness();
  h.commit(h.cmd.saveScheduledIncome(plan));
  const vaultId = randomUUID(), deviceId = randomUUID();
  const s = h.p.scheduledIncomes[0]!;
  const base = { schemaVersion: operationVersion('scheduledIncome'), vaultId, deviceId, entityType: 'scheduledIncome', entityId: s.id, operationId: randomUUID(), deviceSequence: 1, groupId: null, groupIndex: 0, groupSize: 1, parentRevisionIds: [], dependencyOperationIds: [], updatedAt: '2026-12-04T12:00:00Z', action: 'create', payload: s.value } as Operation;
  assertOperation(base);
  assert.equal(portfolioFromRevisions(mergeRevisions([base])).scheduledIncomes[0]!.value.amountCents, plan.amountCents);
  const edit = (amountCents: number, sequence: number): Operation => ({ ...base, operationId: randomUUID(), deviceSequence: sequence, parentRevisionIds: [base.operationId], action: 'replace', payload: { ...s.value, amountCents } } as Operation);
  const left = edit(400000, 2), right = { ...edit(600000, 1), deviceId: randomUUID() } as Operation;
  assert.equal(mergeRevisions([base, left, right]).entities.find(e => e.entityId === s.id)!.status, 'conflict');
});
