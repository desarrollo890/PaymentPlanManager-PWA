import { assertPayload } from '@paymentplan/contracts';
import type { EntityPayloads, EntityType } from '@paymentplan/contracts';
import { live } from './portfolio.ts';
import type { FinancialRecord, Portfolio } from './portfolio.ts';
import { activePlans, cardBalance, planAccruedInterest, quotaBalances, financeView } from './finance.ts';
import { installmentQuotas } from './installments.ts';
import { bankLoanEstimatedTotal, bankLoanLastDueDate, bankLoanProjection, bankLoanSchedule, isProgressiveLoan, progressiveLastDueDate } from './loans.ts';
import { civilDate, cutOnOrAfter, dueDateFor } from './dates.ts';
import { extensionIssues } from './extensions.ts';
import { sumCents } from './money.ts';
import { personalCapital } from './loan-advances.ts';

export const entityTables = { scheduledIncome: 'scheduledIncomes', card: 'cards', balance: 'balances', movement: 'movements', installment: 'installments', statement: 'statements', loan: 'loans',
  loanPayment: 'loanPayments', income: 'incomes', budget: 'budgets', category: 'categories', classification: 'classifications', categoryRule: 'categoryRules', categoryBudget: 'categoryBudgets', recurrence: 'recurrences', occurrence: 'occurrences', cashAccount: 'cashAccounts', cashEntry: 'cashEntries', savingsGoal: 'savingsGoals', savingsEntry: 'savingsEntries', vocalGroup: 'vocalGroups', vocalStudent: 'vocalStudents', vocalEvent: 'vocalEvents', vocalPayment: 'vocalPayments', vocalExemption: 'vocalExemptions', vocalDelivery: 'vocalDeliveries', loanAdvance: 'loanAdvances', closure: 'closures', reminderPreferences: 'reminderPreferences', reminderState: 'reminderStates' } as const;
export type FinancialEntityType = Exclude<EntityType, 'device'>;
export type Change = { [K in FinancialEntityType]: { readonly entityType: K; readonly entityId: string; readonly payload: EntityPayloads[K]; readonly voided: boolean } }[FinancialEntityType];
export interface FinancialIssue { readonly message: string; readonly entityIds: readonly string[] }
export function applyChanges(portfolio: Portfolio, changes: readonly Change[]): Portfolio {
  const result = { ...portfolio };
  for (const change of changes) {
    const key = entityTables[change.entityType];
    const rows = result[key] as readonly FinancialRecord<EntityPayloads[FinancialEntityType]>[];
    (result as unknown as Record<string, unknown>)[key] = [...rows.filter(r => r.id !== change.entityId), { id: change.entityId, value: change.payload, voided: change.voided }];
  }
  return result;
}
function structuralIssues(p: Portfolio, today: string): FinancialIssue[] {
  const issues: FinancialIssue[] = [];
  function issue(message: string, ...entityIds: string[]) { issues.push({ message, entityIds }); }
  const ids = new Set<string>();
  for (const [type, table] of Object.entries(entityTables)) for (const row of p[table as keyof Portfolio]) {
    try {
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.id) || ids.has(row.id)) throw Error('Identidad repetida o inválida.');
      ids.add(row.id); assertPayload(type as FinancialEntityType, row.value);
    } catch (e) { issue(e instanceof Error ? e.message : 'Datos inválidos.', row.id); }
  }
  if (issues.length) return issues;
  const cards = live(p.cards), cardIds = new Set(cards.map(c => c.id)), loanIds = new Set(live(p.loans).map(l => l.id));
  for (const [type, table] of Object.entries(entityTables)) for (const row of live(p[table as keyof Portfolio] as readonly FinancialRecord<object>[])) {
    if ('cardId' in row.value && row.value.cardId !== null && !cardIds.has(row.value.cardId as string)) issue(`El registro ${type} hace referencia a una tarjeta ausente.`, row.id, row.value.cardId as string);
    if ('loanId' in row.value && !loanIds.has(row.value.loanId as string)) issue('El abono hace referencia a un préstamo ausente.', row.id, row.value.loanId as string);
  }
  for (const card of cards) {
    const bases = live(p.balances).filter(b => b.value.cardId === card.id);
    const limitChanges = card.value.limitChanges ?? [];
    if (new Set(limitChanges.map(change => change.id)).size !== limitChanges.length || limitChanges.some(change => change.date > today || change.deltaCents === 0))
      issue('El historial de cambios de límite es inválido.', card.id);
    if (!bases.length) issue('La tarjeta no tiene saldo inicial.', card.id);
    if (bases.length && card.value.archived) {
      try { if (cardBalance(p, card.id, today).debtCents !== 0 || quotaBalances(p, card.id, today).some(q => q.principalCents + q.interestCents + q.futureInterestCents > 0)
        || live(p.movements).some(m => m.value.cardId === card.id && (m.value.scheduled || m.value.date > today))) issue('La tarjeta archivada aún tiene deuda, cuotas o movimientos programados. Reactívala o revisa sus registros.', card.id); } catch { issue('No se pudo comprobar el saldo de la tarjeta archivada.', card.id); }
    }
    for (const b of bases) {
      if (b.value.date > today) issue('El saldo bancario no puede tener fecha futura.', b.id);
      if ((b.value.includedLimitChangeIds ?? []).some(id => !limitChanges.some(change => change.id === id && change.date <= b.value.date)))
        issue('El saldo bancario refiere a un cambio de límite ausente o posterior.', b.id, card.id);
      if (b.value.includedMovementIds.some(id => !p.movements.some(m => m.id === id && m.value.cardId === card.id && !m.voided && !m.value.scheduled && m.value.date <= b.value.date)))
        issue('La conciliación incorpora movimientos ausentes, anulados o posteriores al saldo.', b.id);
    }
    try { dueDateFor(card.value, cutOnOrAfter(card.value.cutDay, today)); } catch { issue('El mes de pago debe producir un vencimiento posterior al corte.', card.id); }
    const cuts = live(p.statements).filter(s => s.value.cardId === card.id);
    if (new Set(cuts.map(s => s.value.cutDate)).size !== cuts.length) issue('Hay dos cortes para la misma fecha. Resuelve cuál conservar.', ...cuts.map(s => s.id));
    for (const cut of cuts) if (cut.value.dueDate <= cut.value.cutDate || cut.value.minimumCents > cut.value.targetCents || cut.value.initialPaidCents > cut.value.targetCents)
      issue('Revisa vencimiento, pago mínimo y pago inicial del corte.', cut.id);
    const plans = activePlans(p, card.id);
    const purchases = plans.filter(r => r.value.purchaseId !== null).map(r => r.value.purchaseId);
    if (new Set(purchases).size !== purchases.length) issue('Una compra fue financiada más de una vez.', ...plans.map(r => r.id));
    for (const plan of plans) {
      try { installmentQuotas(plan.value); } catch (e) { issue(e instanceof Error ? e.message : 'Plan inválido.', plan.id); }
      if (plan.value.purchaseId) {
        const purchase = live(p.movements).find(m => m.id === plan.value.purchaseId);
        if (!purchase || purchase.value.cardId !== card.id || purchase.value.kind !== 'expense' || purchase.value.amountCents < plan.value.principalCents)
          issue('El capital del plan supera la compra o no corresponde a una compra de esta tarjeta.', plan.id);
      }
    }
    if (bases.length && plans.length && !issues.some(i => i.entityIds.some(id => plans.some(r => r.id === id)))) {
      const start = plans.map(r => r.value.startDate).sort()[0]!;
      const repayments = sumCents(live(p.movements).filter(m => m.value.cardId === card.id && m.value.kind === 'payment' && !m.value.scheduled && m.value.date >= start && m.value.date <= today).map(m => m.value.amountCents));
      const classified = sumCents(plans.filter(r => r.value.startDate <= today).map(r => r.value.principalCents + (r.value.interestIncludedInDebt ? r.value.interestCents : planAccruedInterest(r.value, today))));
      if (classified > sumCents([cardBalance(p, card.id, today).debtCents, repayments])) issue('Los planes reclasifican más deuda que la registrada. Revisa los planes y la conciliación bancaria.', ...plans.map(r => r.id));
    }
    const closures = live(p.closures).filter(c => c.value.cardId === card.id);
    for (const closure of closures) {
      const c = closure.value;
      if (c.to < c.from || c.to > today || closures.some(other => other.id !== closure.id && other.value.from <= c.to && other.value.to >= c.from)) issue('Hay cierres inválidos o superpuestos.', closure.id);
      if (sumCents([c.openingDebtCents, c.expensesCents, c.feesCents, c.interestCents, -c.paymentsCents]) !== c.closingDebtCents ||
        sumCents([c.openingAvailableCents, -c.expensesCents, -c.feesCents, -c.interestCents, c.paymentsCents, c.limitChangeCents ?? 0]) !== c.closingAvailableCents) issue('El cierre no cuadra.', closure.id);
    }
  }
  for (const movement of live(p.movements)) {
    const m = movement.value;
    if (m.statementId !== null && (m.kind !== 'payment' || !live(p.statements).some(s => s.id === m.statementId && s.value.cardId === m.cardId && s.value.cutDate <= m.date)))
      issue('El pago debe referirse a un corte de la tarjeta y no ser anterior a él.', movement.id);
    if (m.allocations.length && (m.kind !== 'payment' || sumCents(m.allocations.map(a => a.principalCents + a.interestCents)) > m.amountCents ||
      new Set(m.allocations.map(a => `${a.planId}:${a.quotaNumber}`)).size !== m.allocations.length)) issue('El desglose de cuotas supera el pago o tiene posiciones repetidas.', movement.id);
    for (const a of m.allocations) {
      const plan = p.installments.find(r => r.id === a.planId && r.value.cardId === m.cardId);
      if (!plan) { issue('La atribución refiere a un plan ausente.', movement.id, a.planId); continue; }
      const quota = installmentQuotas(plan.value).find(q => q.number === a.quotaNumber);
      const allocated = live(p.movements).filter(r => r.value.cardId === m.cardId).flatMap(r => r.value.allocations).filter(other => other.planId === a.planId && other.quotaNumber === a.quotaNumber);
      if (!quota || a.principalCents + a.interestCents <= 0 || m.date < plan.value.startDate || sumCents(allocated.map(a => a.principalCents)) > quota.principalCents ||
        sumCents(allocated.map(a => a.interestCents)) > quota.interestCents || (a.interestCents > 0 && !plan.value.interestIncludedInDebt && m.date < quota.cutDate))
        issue('El desglose supera la cuota o incluye interés no devengado. Los pagos programados también reservan su desglose.', movement.id, plan.id);
    }
  }
  for (const loan of live(p.loans)) {
    const payments = live(p.loanPayments).filter(a => a.value.loanId === loan.id);
    if (loan.value.balanceDate > today || payments.some(a => a.value.date < loan.value.balanceDate))
      issue('Revisa el préstamo: sus abonos no pueden ser anteriores al saldo inicial.', loan.id, ...payments.map(a => a.id));
    if (loan.value.loanType === 'bank') {
      try {
        const schedule = bankLoanSchedule(loan.value);
        const confirmed = payments.filter(a => a.value.settledInstallmentDate);
        if (confirmed.some(a => a.value.scheduled || a.value.date > today || !schedule.some(row => row.dueDate === a.value.settledInstallmentDate)) ||
          new Set(confirmed.map(a => a.value.settledInstallmentDate)).size !== confirmed.length)
          issue('Revisa las cuotas confirmadas: deben corresponder a pagos reales y no estar repetidas.', loan.id, ...confirmed.map(a => a.id));
        if (loan.value.firstPaymentDate! <= loan.value.balanceDate) issue('La primera cuota debe ser posterior al saldo inicial.', loan.id);
        const lastDue = isProgressiveLoan(loan.value) ? progressiveLastDueDate(loan.value) : bankLoanLastDueDate(loan.value.firstPaymentDate!, loan.value.termMonths!, loan.value.paymentFrequency ?? 'monthly');
        if (loan.value.dueDate !== lastDue) issue('El vencimiento debe coincidir con la última cuota estimada.', loan.id);
        if (sumCents(payments.map(a => a.value.amountCents)) > bankLoanEstimatedTotal(schedule, payments))
          issue('Los pagos bancarios superan el total estimado del contrato.', loan.id, ...payments.map(a => a.id));
        const projection = bankLoanProjection(loan.value, payments, today);
        if (projection.overpaidCents > 0) issue('Los pagos bancarios superan el saldo estimado disponible.', loan.id, ...payments.map(a => a.id));
        if (loan.value.archived && projection.balanceCents > 0)
          issue('Solo puedes archivar un préstamo liquidado.', loan.id);
      } catch (e) { issue(e instanceof Error ? e.message : 'Revisa la amortización del préstamo bancario.', loan.id); }
    } else {
      if (payments.some(a => a.value.settledInstallmentDate)) issue('Solo los préstamos bancarios admiten cuotas confirmadas.', loan.id);
      if ((loan.value.annualRateBasisPoints ?? null) !== null || (loan.value.paymentFrequency ?? 'monthly') !== 'monthly' ||
        (loan.value.termMonths ?? null) !== null || (loan.value.firstPaymentDate ?? null) !== null || (loan.value.amortizationMethod ?? 'annuity') !== 'annuity' ||
        (loan.value.remainingInstallments ?? null) !== null || (loan.value.nextCapitalCents ?? null) !== null)
        issue('Los préstamos personales no deben contener condiciones de amortización bancaria.', loan.id);
      if (sumCents(payments.map(a => a.value.amountCents)) > personalCapital(p, loan.value, loan.id, today))
        issue('Revisa el préstamo: sus abonos no pueden superar el capital.', loan.id, ...payments.map(a => a.id));
    }
    if (loan.value.includeReceivedMoney && loan.value.dueDate !== null && loan.value.dueDate < loan.value.balanceDate) issue('El préstamo recibido no puede vencer antes de recibir el dinero.', loan.id);
    if (loan.value.loanType !== 'bank' && loan.value.archived && sumCents(payments.filter(a => !a.value.scheduled && a.value.date <= today).map(a => a.value.amountCents)) !== personalCapital(p, loan.value, loan.id, today))
      issue('Solo puedes archivar un préstamo liquidado.', loan.id);
  }
  for (const a of live(p.loanAdvances)) {
    const loan = live(p.loans).find(l => l.id === a.value.loanId);
    if (!loan || loan.value.loanType === 'bank') issue('El nuevo préstamo debe pertenecer a una ficha de préstamo personal.', a.id);
    else if (a.value.date < loan.value.balanceDate) issue('El nuevo préstamo no puede ser anterior al inicio de la ficha.', a.id, loan.id);
    if (a.value.date > today) issue('El nuevo préstamo debe tener una fecha real.', a.id);
  }
  for (const type of ['income', 'reminderPreferences'] as const) if (p[entityTables[type]].filter(r => !r.voided).length > 1) issue(`Hay dos configuraciones de ${type}. Resuelve cuál conservar.`, ...p[entityTables[type]].filter(r => !r.voided).map(r => r.id));
  for (const b of live(p.budgets)) if (b.value.payday !== paydayForBudget(b.value.payday)) issue('El presupuesto debe ser del 15 o último día del mes.', b.id);
  if (new Set(live(p.budgets).map(b => b.value.payday)).size !== live(p.budgets).length) issue('Hay presupuestos repetidos para la misma quincena.', ...live(p.budgets).map(b => b.id));
  const receiptIds = new Set<string>();
  for (const s of live(p.scheduledIncomes)) {
    const account = live(p.cashAccounts).find(a => a.id === s.value.accountId);
    if (!account || account.value.kind !== 'debit') issue('El ingreso programado requiere una cuenta de débito.', s.id, s.value.accountId);
    if (s.value.cashEntryId) {
      const entry = live(p.cashEntries).find(e => e.id === s.value.cashEntryId);
      if (receiptIds.has(s.value.cashEntryId)) issue('Un depósito no puede cubrir dos ingresos programados.', s.id, s.value.cashEntryId);
      receiptIds.add(s.value.cashEntryId);
      if (!entry || entry.value.kind !== 'income' || entry.value.accountId !== s.value.accountId || entry.value.payrollPayday || entry.value.date > today || s.value.cancelled)
        issue('El depósito del ingreso programado es inconsistente. Corrige su recepción.', s.id, s.value.cashEntryId);
    }
  }
  issues.push(...extensionIssues(p, today));
  return issues;
}
function paydayForBudget(date: string): string {
  const { year, month, day } = civilDate(date);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0), last = month === 2 ? leap ? 29 : 28 : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day === 15 || day === last ? date : '';
}
export function assertPortfolio(p: Portfolio, today: string): void {
  const issues = portfolioIssues(p, today); if (issues.length) throw Error(issues.map(i => i.message).join('\n'));
}
export function portfolioIssues(p: Portfolio, today: string): FinancialIssue[] {
  try { const issues = structuralIssues(p, today); if (!issues.length) financeView(p, today); return issues; }
  catch (e) { return [{ message: e instanceof Error ? e.message : 'No se pueden calcular los registros recibidos.',
    entityIds: Object.values(entityTables).flatMap(table => p[table].filter(r => !r.voided).map(r => r.id)) }]; }
}
