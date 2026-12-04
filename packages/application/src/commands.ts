import { canonical } from '@paymentplan/contracts';
import type { ScheduledIncome } from '@paymentplan/contracts';
import { isScheduledDeposit, scheduledIncomeLabel } from '@paymentplan/domain';
import type { Category, CategoryRule, CategoryBudget, CashAccount, CashEntry, SavingsGoal, SavingsEntry, VocalGroup, VocalStudent, VocalEvent, VocalPayment, VocalDelivery, Recurrence, EntityPayloads, Balance, Budget, Card, Income, Installment, Loan, Movement, ReminderPreferences, ReminderState, Statement } from '@paymentplan/contracts';
import { activePlans, applyChanges, assertPortfolio, bankLoanSchedule, cutOnOrAfter, estimateStatement, freeDebt, installmentQuotas, latestBalance,
  live, addMonths, recurrenceDates, goalSaved, periodReport, planEditReason, statementsFor, sumCents, paydayFor, payrollReceiptDate, civilDate, cashBalance, tandaSchedule, suggestedQuota, vocalEventSummary, personalCapital } from '@paymentplan/domain';
import type { FinancialEntityType, Change, FinancialRecord, Portfolio, Tanda } from '@paymentplan/domain';
import { sha256 } from '@paymentplan/crypto';

export interface CommandContext { readonly today: string; readonly now: string; readonly newId: () => string }
function record<T>(records: readonly FinancialRecord<T>[], id: string): FinancialRecord<T> {
  const row = records.find(r => r.id === id); if (!row) throw Error('Registro no encontrado.'); return row;
}
export class FinancialCommands {
  readonly portfolio: Portfolio; readonly context: CommandContext;
  constructor(portfolio: Portfolio, context: CommandContext) { this.portfolio = portfolio; this.context = context; }
  private stamp() { return { recordedAt: this.context.now, legacyOrdinal: null }; }
  saveScheduledIncome(payload: Omit<ScheduledIncome, 'cashEntryId'>, id?: string, count = 1): Change[] {
    const old = id ? record(this.portfolio.scheduledIncomes, id) : null;
    if (old?.value.cashEntryId) throw Error('El ingreso ya fue recibido. Edita su recepción.');
    const payrollId = live(this.portfolio.incomes)[0]?.value.payrollAccountId;
    const account = live(this.portfolio.cashAccounts).find(a => a.id === payload.accountId);
    if (!account || account.value.archived || (!old && account.id !== payrollId)) throw Error('Vincula una cuenta de nómina activa en Preferencias.');
    if (!Number.isInteger(count) || count < 1 || count > 10 || (id && count !== 1)) throw Error('Programa entre 1 y 10 entregas.');
    const changes: Change[] = Array.from({ length: count }, (_, i) => ({ entityType: 'scheduledIncome', entityId: id ?? this.context.newId(), voided: false,
      payload: { ...payload, date: addMonths(payload.date, i * (payload.kind === 'aguinaldo' ? 12 : 6)), note: payload.note.trim(), cashEntryId: null } }));
    return this.checked(changes);
  }
  async receiveScheduledIncome(id: string, date: string, amountCents: number, existingId?: string): Promise<Change[]> {
    const s = record(this.portfolio.scheduledIncomes, id);
    if (s.voided || s.value.cancelled || date > this.context.today) throw Error('Selecciona un ingreso vigente y una fecha real de recepción.');
    if (s.value.cashEntryId && !existingId) return [];
    const account = record(this.portfolio.cashAccounts, s.value.accountId);
    if (account.voided || account.value.archived || date < account.value.openingDate) throw Error('La cuenta debe estar activa y la recepción debe ser posterior a su saldo inicial.');
    const entryId = s.value.cashEntryId ?? existingId ?? await stableId('scheduled-income:' + id);
    if (s.value.cashEntryId && existingId !== s.value.cashEntryId) throw Error('Depósito no válido.');
    const linked = existingId && !s.value.cashEntryId ? record(this.portfolio.cashEntries, existingId) : null;
    if (linked && (linked.voided || linked.value.accountId !== account.id || linked.value.kind !== 'income' || linked.value.payrollPayday || isScheduledDeposit(this.portfolio, linked.id))) throw Error('Selecciona un depósito libre de la misma cuenta.');
    return this.checked([
      { entityType: 'cashEntry', entityId: entryId, voided: false, payload: linked?.value ?? { accountId: s.value.accountId, toAccountId: null, cardMovementId: null, date, amountCents, kind: 'income', categoryId: null, description: scheduledIncomeLabel[s.value.kind] } },
      { entityType: 'scheduledIncome', entityId: id, voided: false, payload: { ...s.value, cashEntryId: entryId } }
    ]);
  }
  undoScheduledIncomeReceipt(id: string): Change[] {
    const s = record(this.portfolio.scheduledIncomes, id);
    if (!s.value.cashEntryId) return [];
    const entry = record(this.portfolio.cashEntries, s.value.cashEntryId);
    return this.checked([{ entityType: 'cashEntry', entityId: entry.id, payload: entry.value, voided: true },
      { entityType: 'scheduledIncome', entityId: id, payload: { ...s.value, cashEntryId: null }, voided: false }]);
  }
  private checked(changes: Change[]): Change[] { assertPortfolio(applyChanges(this.portfolio, changes), this.context.today); return changes; }
  private editableDate(cardId: string, date: string): void {
    if (live(this.portfolio.closures).some(c => c.value.cardId === cardId && c.value.from <= date && c.value.to >= date)) throw Error('Reabre el periodo cerrado antes de modificar sus movimientos.');
  }
  saveCard(value: Card, base?: Pick<Balance, 'date' | 'availableCents' | 'debtCents'>, id?: string): Change[] {
    const entityId = id ?? this.context.newId();
    const previous = id ? record(this.portfolio.cards, id).value : undefined;
    const delta = previous ? sumCents([value.limitCents, -previous.limitCents]) : 0;
    if (delta) this.editableDate(entityId, this.context.today);
    const limitChanges = previous?.limitChanges ?? [];
    const history = delta ? { limitChanges: [...limitChanges, { id: this.context.newId(), date: this.context.today, deltaCents: delta }] }
      : previous?.limitChanges ? { limitChanges } : {};
    const { limitChanges: _ignored, ...fields } = value;
    const changes: Change[] = [{ entityType: 'card', entityId, payload: { ...fields, ...history, name: value.name.trim(), bank: value.bank.trim(), color: value.color.toUpperCase() }, voided: false }];
    if (!id) {
      if (!base || base.date > this.context.today || base.availableCents < 0) throw Error('Indica saldos iniciales y una fecha de hoy o anterior.');
      changes.push({ entityType: 'balance', entityId: this.context.newId(), payload: { ...base, cardId: entityId, includedMovementIds: [], interestIncluded: false, ...this.stamp() }, voided: false });
    }
    return this.checked(changes);
  }
  recordMovement(input: Omit<Movement, 'recordedAt' | 'legacyOrdinal' | 'scheduled' | 'reconciled' | 'importReference'>, id?: string): Change[] {
    const base = latestBalance(this.portfolio, input.cardId);
    if (input.date < base.value.date) throw Error('Registra movimientos desde la fecha del último saldo bancario.');
    this.editableDate(input.cardId, input.date);
    const previous = id ? record(this.portfolio.movements, id) : null;
    if (previous) {
      this.editableDate(input.cardId, previous.value.date);
      if (previous.value.reconciled || this.portfolio.balances.some(b => b.value.includedMovementIds.includes(previous.id))) throw Error('El movimiento ya está incorporado a una conciliación bancaria.');
      if (activePlans(this.portfolio, input.cardId).some(p => p.value.purchaseId === id)) throw Error('Deshaz el plan antes de modificar su compra.');
    }
    const changes: Change[] = [];
    let statementId = input.statementId;
    if (input.kind === 'payment') {
      const card = record(this.portfolio.cards, input.cardId), cuts = statementsFor(this.portfolio, card, this.context.today);
      const cut = statementId ? cuts.find(s => s.id === statementId) : cuts.find(s => s.value.cutDate <= this.context.today) ?? cuts[0];
      if (statementId && (!cut || input.date < cut.value.cutDate)) throw Error('El pago aplicado no puede ser anterior al corte.');
      if (cut && input.date >= cut.value.cutDate) {
        statementId = cut.id.startsWith('estimate:') ? this.context.newId() : cut.id;
        if (!this.portfolio.statements.some(s => s.id === statementId)) changes.push({ entityType: 'statement', entityId: statementId, payload: cut.value, voided: false });
      }
    }
    if (id && input.kind === 'payment') for (const classification of live(this.portfolio.classifications).filter(c => c.value.movementId === id))
      changes.push({ entityType: 'classification', entityId: classification.id, payload: classification.value, voided: true });
    changes.push({ entityType: 'movement', entityId: id ?? this.context.newId(), payload: { ...input, description: input.description.trim(), statementId,
      scheduled: input.date > this.context.today, reconciled: false, importReference: previous?.value.importReference ?? null,
      ...(previous ? { recordedAt: previous.value.recordedAt, legacyOrdinal: previous.value.legacyOrdinal } : this.stamp()) }, voided: false });
    return this.checked(changes);
  }
  changeMovement(id: string, action: 'void' | 'restore' | 'realize'): Change[] {
    const movement = record(this.portfolio.movements, id), m = movement.value;
    if (this.portfolio.cashEntries.some(e => e.value.cardMovementId === id)) throw Error('Este pago está vinculado a una cuenta. Anúlalo o restáuralo desde Cuentas para actualizar ambos saldos.');
    this.editableDate(m.cardId, m.date);
    if (m.reconciled || this.portfolio.balances.some(b => b.value.includedMovementIds.includes(id))) throw Error('Un movimiento conciliado conserva su historial.');
    if (activePlans(this.portfolio, m.cardId).some(p => p.value.purchaseId === id)) throw Error('Deshaz el plan antes de modificar su compra.');
    if (action === 'realize' && (movement.voided || (!m.scheduled && m.date <= this.context.today))) throw Error('El movimiento ya está realizado o está anulado.');
    if (action === 'realize') this.editableDate(m.cardId, this.context.today);
    return this.checked([{ entityType: 'movement', entityId: id, payload: action === 'realize' ? { ...m, scheduled: false, date: this.context.today } : m, voided: action === 'void' }]);
  }
  assignPayment(id: string, allocations: Movement['allocations']): Change[] {
    const row = record(this.portfolio.movements, id);
    if (row.voided || row.value.kind !== 'payment') throw Error('Selecciona un pago vigente.');
    this.editableDate(row.value.cardId, row.value.date);
    return this.checked([{ entityType: 'movement', entityId: id, payload: { ...row.value, allocations }, voided: false }]);
  }
  deleteCard(id: string): Change[] {
    const card = record(this.portfolio.cards, id);
    if (card.voided) throw Error('La tarjeta ya está eliminada.');
    const changes: Change[] = [{ entityType: 'card', entityId: id, payload: card.value, voided: true }];
    const movementIds = new Set(this.portfolio.movements.filter(m => m.value.cardId === id).map(m => m.id));
    if (live(this.portfolio.cashEntries).some(e => e.value.cardMovementId !== null && movementIds.has(e.value.cardMovementId))) throw Error('La tarjeta tiene pagos vinculados a cuentas. Conserva su historial archivándola al liquidarla.');
    for (const row of live(this.portfolio.recurrences).filter(r => r.value.cardId === id)) changes.push({ entityType: 'recurrence', entityId: row.id, payload: row.value, voided: true });
    for (const row of live(this.portfolio.occurrences).filter(r => movementIds.has(r.value.movementId))) changes.push({ entityType: 'occurrence', entityId: row.id, payload: row.value, voided: true });
    for (const row of live(this.portfolio.classifications).filter(r => movementIds.has(r.value.movementId))) changes.push({ entityType: 'classification', entityId: row.id, payload: row.value, voided: true });
    for (const row of live(this.portfolio.categoryRules).filter(r => r.value.cardId === id)) changes.push({ entityType: 'categoryRule', entityId: row.id, payload: row.value, voided: true });
    const collections = [['balance', this.portfolio.balances], ['movement', this.portfolio.movements], ['installment', this.portfolio.installments],
      ['statement', this.portfolio.statements], ['closure', this.portfolio.closures]] as const;
    for (const [entityType, rows] of collections) for (const row of live(rows as readonly FinancialRecord<{ cardId: string }> []))
      if (row.value.cardId === id) changes.push({ entityType, entityId: row.id, payload: row.value, voided: true } as Change);
    return this.checked(changes);
  }
  deleteLoan(id: string): Change[] {
    const loan = record(this.portfolio.loans, id);
    if (loan.voided || this.portfolio.loanPayments.some(a => a.value.loanId === id) || this.portfolio.loanAdvances.some(a => a.value.loanId === id)) throw Error('Solo puedes eliminar un préstamo sin historial de abonos ni nuevos préstamos.');
    return this.checked([{ entityType: 'loan', entityId: id, payload: loan.value, voided: true }]);
  }
  savePlan(input: Omit<Installment, 'recordedAt' | 'legacyOrdinal' | 'interestIncorporatedThrough'>, id?: string, newPurchase = false): Change[] {
    const card = record(this.portfolio.cards, input.cardId), previous = id ? record(this.portfolio.installments, id) : null;
    const inputPlan: Installment = { ...input, description: input.description.trim(), interestIncorporatedThrough: previous?.value.interestIncorporatedThrough ?? null,
      ...(previous ? { recordedAt: previous.value.recordedAt, legacyOrdinal: previous.value.legacyOrdinal } : this.stamp()) };
    if (inputPlan.amortization) {
      // Generate the amortization total before validating the stored plan.
      const { amortize } = domainAmortization;
      (inputPlan as { interestCents: number }).interestCents = sumCents(amortize(inputPlan.principalCents, inputPlan.months, inputPlan.amortization).map(q => q.interestCents));
    }
    installmentQuotas(inputPlan);
    const changes: Change[] = [];
    const financialChanged = !previous || canonical({ ...inputPlan, description: previous.value.description }) !== canonical(previous.value);
    if (financialChanged) {
      if (previous) {
        const reason = planEditReason(this.portfolio, previous, this.context.today); if (reason) throw Error(reason);
        if (inputPlan.cardId !== previous.value.cardId || inputPlan.startDate !== previous.value.startDate || inputPlan.purchaseId !== previous.value.purchaseId) throw Error('Conserva la tarjeta, compra y fecha original del plan.');
      }
      const currentCut = statementsFor(this.portfolio, card, this.context.today).find(statement => statement.value.cutDate <= this.context.today);
      const appliesToCurrentCut = inputPlan.firstCutDate < this.context.today;
      if (inputPlan.startDate < latestBalance(this.portfolio, card.id).value.date || inputPlan.startDate > this.context.today ||
        inputPlan.firstCutDate !== cutOnOrAfter(card.value.cutDay, inputPlan.firstCutDate)) throw Error('El primer corte debe coincidir con el día de corte de la tarjeta.');
      if (appliesToCurrentCut && (!currentCut || !currentCut.value.estimated || currentCut.value.cutDate !== inputPlan.firstCutDate ||
        inputPlan.startDate !== currentCut.value.cutDate || newPurchase))
        throw Error('Solo puedes aplicar un diferimiento al corte recién emitido, todavía estimado, y con la primera cuota en ese mismo corte.');
      if (appliesToCurrentCut) this.editableDate(card.id, inputPlan.firstCutDate);
      const without = previous ? applyChanges(this.portfolio, [{ entityType: 'installment', entityId: id!, payload: previous.value, voided: true }]) : this.portfolio;
      if (!newPurchase && inputPlan.principalCents + (inputPlan.interestIncludedInDebt ? inputPlan.interestCents : 0) > freeDebt(without, card.id, this.context.today))
        throw Error('El importe supera la deuda disponible para dividir.');
      if (newPurchase) {
        if (previous || inputPlan.purchaseId || inputPlan.interestIncludedInDebt) throw Error('Una compra nueva no tiene intereses incorporados ni compra previa.');
        const purchaseId = this.context.newId();
        changes.push({ entityType: 'movement', entityId: purchaseId, payload: { cardId: card.id, date: inputPlan.startDate, amountCents: inputPlan.principalCents,
          kind: 'expense', description: inputPlan.description, scheduled: false, reconciled: false, statementId: null, allocations: [], importReference: null, ...this.stamp() }, voided: false });
        (inputPlan as { purchaseId: string | null }).purchaseId = purchaseId;
      }
    }
    changes.push({ entityType: 'installment', entityId: id ?? this.context.newId(), payload: inputPlan, voided: false }); return this.checked(changes);
  }
  cancelPlan(id: string): Change[] {
    const plan = record(this.portfolio.installments, id); if (plan.voided) throw Error('El plan ya está deshecho.');
    const changes: Change[] = [{ entityType: 'installment', entityId: id, payload: plan.value, voided: true }];
    if (!plan.value.interestIncludedInDebt) for (const q of installmentQuotas(plan.value).filter(q => q.cutDate <= this.context.today &&
      (plan.value.interestIncorporatedThrough === null || q.cutDate > plan.value.interestIncorporatedThrough) && q.interestCents > 0)) {
      this.editableDate(plan.value.cardId, q.cutDate);
      changes.push({ entityType: 'movement', entityId: this.context.newId(), payload: { cardId: plan.value.cardId, date: q.cutDate, amountCents: q.interestCents,
        kind: 'interest', description: `Interés devengado: ${plan.value.description}`, scheduled: false, reconciled: false, statementId: null, allocations: [], importReference: null, ...this.stamp() }, voided: false });
    }
    return this.checked(changes);
  }
  reconcile(cardId: string, value: Pick<Balance, 'date' | 'debtCents' | 'availableCents'>): Change[] {
    if (value.date < latestBalance(this.portfolio, cardId).value.date || value.date > this.context.today) throw Error('La conciliación debe estar entre el último saldo y hoy.');
    const included = live(this.portfolio.movements).filter(m => m.value.cardId === cardId && !m.value.scheduled && m.value.date <= value.date);
    const changes: Change[] = included.filter(m => !m.value.reconciled).map(m => ({ entityType: 'movement', entityId: m.id, payload: { ...m.value, reconciled: true }, voided: false }));
    changes.push(...live(this.portfolio.installments).filter(p => p.value.cardId === cardId).map(p => ({ entityType: 'installment' as const, entityId: p.id,
      payload: { ...p.value, interestIncorporatedThrough: value.date }, voided: false })));
    const limitChanges = record(this.portfolio.cards, cardId).value.limitChanges?.filter(change => change.date <= value.date) ?? [];
    changes.push({ entityType: 'balance', entityId: this.context.newId(), payload: { ...value, cardId, includedMovementIds: included.map(m => m.id),
      ...(limitChanges.length ? { includedLimitChangeIds: limitChanges.map(change => change.id) } : {}), interestIncluded: true, ...this.stamp() }, voided: false });
    return this.checked(changes);
  }
  saveStatement(cardId: string, input: Pick<Statement, 'cutDate' | 'dueDate' | 'targetCents' | 'minimumCents' | 'initialPaidCents'>, confirmEstimate = false, id?: string, bankIncludesPayments = false): Change[] {
    if (input.cutDate > this.context.today) throw Error('Confirma el corte cuando llegue su fecha; los futuros siguen siendo proyecciones.');
    const card = record(this.portfolio.cards, cardId), previous = statementsFor(this.portfolio, card, this.context.today).find(s => s.id === id || s.value.cutDate === input.cutDate);
    if (confirmEstimate && (!previous || previous.value.targetCents !== input.targetCents)) throw Error('El estimado cambió. Vuelve a consultarlo antes de confirmar.');
    const same = previous && previous.value.cutDate === input.cutDate && previous.value.targetCents === input.targetCents;
    const stored = previous && !previous.id.startsWith('estimate:') ? previous.id : null;
    const included = bankIncludesPayments ? live(this.portfolio.movements).filter(m => m.value.cardId === cardId && m.value.kind === 'payment' && !m.value.scheduled &&
      m.value.date >= input.cutDate && m.value.date <= this.context.today && (!m.value.statementId || m.value.statementId === stored || m.value.statementId === previous?.id)).map(m => m.id)
      : same && confirmEstimate && previous.value.estimated ? live(this.portfolio.movements).filter(m => m.value.cardId === cardId &&
      m.value.kind === 'payment' && !m.value.scheduled && m.value.date === input.cutDate).map(m => m.id) : same && !previous.value.estimated ? previous.value.includedPaymentIds : [];
    return this.checked([{ entityType: 'statement', entityId: previous && !previous.id.startsWith('estimate:') ? previous.id : this.context.newId(), payload: { ...input,
      cardId, estimated: false, balanceReferenceDate: null, includedPaymentIds: included, reservedCents: previous?.value.reservedCents ?? 0 }, voided: false }]);
  }
  reserve(cardId: string, cutDate: string, reservedCents: number): Change[] {
    const card = record(this.portfolio.cards, cardId), previous = statementsFor(this.portfolio, card, this.context.today).find(s => s.value.cutDate === cutDate)
      ?? estimateStatement(this.portfolio, card, cutDate, this.context.today);
    return this.checked([{ entityType: 'statement', entityId: previous.id.startsWith('estimate:') ? this.context.newId() : previous.id,
      payload: { ...previous.value, reservedCents }, voided: false }]);
  }
  saveLoan(input: Omit<Loan, 'recordedAt' | 'legacyOrdinal'>, id?: string): Change[] {
    const previous = id ? record(this.portfolio.loans, id) : null;
    const hasPayments = Boolean(previous && this.portfolio.loanPayments.some(a => a.value.loanId === id));
    const changedBankTerms = previous && ((input.loanType ?? 'personal') !== (previous.value.loanType ?? 'personal') ||
      (input.annualRateBasisPoints ?? null) !== (previous.value.annualRateBasisPoints ?? null) ||
      (input.paymentFrequency ?? 'monthly') !== (previous.value.paymentFrequency ?? 'monthly') ||
      (input.termMonths ?? null) !== (previous.value.termMonths ?? null) ||
      (input.amortizationMethod ?? 'annuity') !== (previous.value.amortizationMethod ?? 'annuity') ||
      (input.remainingInstallments ?? null) !== (previous.value.remainingInstallments ?? null) ||
      (input.nextCapitalCents ?? null) !== (previous.value.nextCapitalCents ?? null) ||
      (input.vatBasisPoints ?? 1600) !== (previous.value.vatBasisPoints ?? 1600) ||
      (input.exemptInterestBasisPoints ?? 0) !== (previous.value.exemptInterestBasisPoints ?? 0) ||
      (input.firstPaymentDate ?? null) !== (previous.value.firstPaymentDate ?? null));
    if (hasPayments && (input.principalCents !== previous!.value.principalCents || input.balanceDate !== previous!.value.balanceDate ||
      input.includeReceivedMoney !== previous!.value.includeReceivedMoney || changedBankTerms))
      throw Error('Con abonos registrados conserva capital, origen y condiciones de amortización.');
    const charge = input.chargeAccountId ?? null;
    if (charge !== null && charge !== (previous?.value.chargeAccountId ?? null)) {
      const account = live(this.portfolio.cashAccounts).find(a => a.id === charge);
      if ((input.loanType ?? 'personal') !== 'bank' || !account || account.value.kind !== 'debit' || account.value.archived) throw Error('La cuenta de cargo debe ser una cuenta de débito activa y solo aplica a préstamos bancarios.');
    }
    return this.checked([{ entityType: 'loan', entityId: id ?? this.context.newId(), payload: { ...input, person: input.person.trim(), description: input.description.trim(),
      ...(previous ? { recordedAt: previous.value.recordedAt, legacyOrdinal: previous.value.legacyOrdinal } : this.stamp()) }, voided: false }]);
  }
  // Otro préstamo de la misma persona: aumenta el saldo de su ficha. Una ficha liquidada o archivada se reabre sola.
  addLoanAdvance(loanId: string, date: string, amountCents: number, description: string, includeReceivedMoney: boolean): Change[] {
    const loan = record(this.portfolio.loans, loanId);
    if (loan.voided || loan.value.loanType === 'bank') throw Error('Solo las fichas de préstamo personal admiten un nuevo préstamo.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw Error('Captura un importe mayor a cero.');
    if (date > this.context.today) throw Error('Registra la fecha real en que recibiste el dinero.');
    if (date < loan.value.balanceDate) throw Error('La fecha no puede ser anterior al inicio de la ficha.');
    const changes: Change[] = [];
    if (loan.value.archived) changes.push({ entityType: 'loan', entityId: loanId, payload: { ...loan.value, archived: false }, voided: false });
    changes.push({ entityType: 'loanAdvance', entityId: this.context.newId(), payload: { loanId, date, amountCents, description: description.trim(), includeReceivedMoney }, voided: false });
    return this.checked(changes);
  }
  voidLoanAdvance(id: string): Change[] {
    const advance = record(this.portfolio.loanAdvances, id), loan = record(this.portfolio.loans, advance.value.loanId);
    const paid = live(this.portfolio.loanPayments).filter(a => a.value.loanId === loan.id && !a.value.scheduled && a.value.date <= this.context.today).reduce((t, a) => t + a.value.amountCents, 0);
    const capital = personalCapital(this.portfolio, loan.value, loan.id, this.context.today) - (advance.voided ? 0 : advance.value.amountCents);
    if (!advance.voided && paid > capital) throw Error('Los abonos registrados superan el capital sin este préstamo. Anula primero los abonos que correspondan.');
    return this.checked([{ entityType: 'loanAdvance', entityId: id, payload: advance.value, voided: true }]);
  }
  private validateSettledInstallment(loanId: string, date: string, paymentId?: string): void {
    const loan = record(this.portfolio.loans, loanId);
    if (loan.voided || loan.value.archived || loan.value.loanType !== 'bank') throw Error('Solo los préstamos bancarios vigentes tienen cuotas confirmables.');
    if (!bankLoanSchedule(loan.value).some(row => row.dueDate === date)) throw Error('Selecciona una cuota del calendario de este préstamo.');
    if (live(this.portfolio.loanPayments).some(p => p.id !== paymentId && p.value.loanId === loanId && p.value.settledInstallmentDate === date))
      throw Error('Esa cuota ya tiene un pago confirmado.');
  }
  loanPayment(loanId: string, date: string, amountCents: number, description: string, settledInstallmentDate?: string): Change[] {
    if (record(this.portfolio.loans, loanId).value.archived) throw Error('Reabre el préstamo antes de registrar un abono.');
    if (settledInstallmentDate) {
      if (date > this.context.today) throw Error('Solo un pago realizado puede confirmar una cuota.');
      this.validateSettledInstallment(loanId, settledInstallmentDate);
    }
    return this.checked([{ entityType: 'loanPayment', entityId: this.context.newId(), payload: { loanId, date, amountCents, description: description.trim(), scheduled: date > this.context.today,
      ...(settledInstallmentDate ? { settledInstallmentDate } : {}), ...this.stamp() }, voided: false }]);
  }
  confirmLoanInstallment(paymentId: string, dueDate: string | null): Change[] {
    const payment = record(this.portfolio.loanPayments, paymentId);
    if (payment.voided || payment.value.scheduled || payment.value.date > this.context.today) throw Error('Selecciona un pago realizado que no esté anulado.');
    if (dueDate) this.validateSettledInstallment(payment.value.loanId, dueDate, paymentId);
    const { settledInstallmentDate: _previous, ...value } = payment.value;
    return this.checked([{ entityType: 'loanPayment', entityId: paymentId, payload: { ...value, ...(dueDate ? { settledInstallmentDate: dueDate } : {}) }, voided: false }]);
  }
  // Paga una cuota bancaria vencida: registra el abono al préstamo y el cargo en su cuenta, siempre con ids derivados para no duplicar.
  async payLoanInstallment(loanId: string, dueDate: string, amountCents: number, settled = false): Promise<Change[]> {
    const loan = record(this.portfolio.loans, loanId), account = this.portfolio.cashAccounts.find(a => a.id === loan.value.chargeAccountId && !a.voided);
    if (loan.voided || loan.value.archived || loan.value.loanType !== 'bank') throw Error('Solo puedes pagar cuotas de préstamos bancarios vigentes.');
    if (!account || account.value.kind !== 'debit' || account.value.archived) throw Error('Vincula una cuenta de débito de cargo en el préstamo.');
    if (dueDate > this.context.today) throw Error('La cuota aún no vence.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw Error('Captura un pago mayor a cero.');
    const payday = paydayFor(dueDate), income = live(this.portfolio.incomes)[0]?.value, payroll = this.portfolio.cashAccounts.find(a => a.id === income?.payrollAccountId && !a.voided);
    if (payroll && payday <= this.context.today && payday >= payroll.value.openingDate &&
      !live(this.portfolio.cashEntries).some(e => e.value.accountId === payroll.id && e.value.kind === 'income' && (e.value.payrollPayday === payday || (!e.value.payrollPayday && e.value.date === payday))))
      throw Error(`Confirma primero en Presupuesto el ingreso del ${payday}.`);
    const paymentId = await stableId('loanInstallment:' + loanId + ':' + dueDate), entryId = await stableId('loanInstallmentCash:' + loanId + ':' + dueDate);
    const payment = this.portfolio.loanPayments.find(r => r.id === paymentId);
    if (payment && !payment.voided) throw Error('Esa cuota ya está pagada.');
    this.validateSettledInstallment(loanId, dueDate, paymentId);
    const description = `Pago de préstamo ${loan.value.person}`;
    const entry: CashEntry = { accountId: account.id, toAccountId: null, cardMovementId: null, date: dueDate, amountCents, kind: 'expense', categoryId: null, description };
    return this.checked([
      { entityType: 'loanPayment', entityId: paymentId, payload: { loanId, date: dueDate, amountCents, description, scheduled: false,
        ...(settled ? { settledInstallmentDate: dueDate } : {}), ...(payment ? { recordedAt: payment.value.recordedAt, legacyOrdinal: payment.value.legacyOrdinal } : this.stamp()) }, voided: false },
      { entityType: 'cashEntry', entityId: entryId, payload: entry, voided: false },
    ]);
  }
  changeLoanPayment(id: string, action: 'void' | 'restore' | 'realize'): Change[] {
    const p = record(this.portfolio.loanPayments, id);
    if (action === 'realize' && (p.voided || (!p.value.scheduled && p.value.date <= this.context.today))) throw Error('El abono ya está realizado o anulado.');
    return this.checked([{ entityType: 'loanPayment', entityId: id, payload: action === 'realize' ? { ...p.value, date: this.context.today, scheduled: false } : p.value, voided: action === 'void' }]);
  }
  saveIncome(payload: Income): Change[] {
    const previous = live(this.portfolio.incomes)[0]?.value, payroll = payload.payrollAccountId ?? null;
    if (payroll !== null && payroll !== (previous?.payrollAccountId ?? null)) {
      const account = this.portfolio.cashAccounts.find(a => a.id === payroll && !a.voided);
      if (!account || account.value.kind !== 'debit' || account.value.archived) throw Error('Selecciona una cuenta de débito activa como cuenta de nómina.');
    }
    const voucher = payload.voucherAccountId ?? null;
    if ((payload.voucherCents ?? 0) > 0 && !voucher) throw Error('Elige la cuenta donde se depositan los vales.');
    if (voucher !== null && voucher !== (previous?.voucherAccountId ?? null)) {
      const account = this.portfolio.cashAccounts.find(a => a.id === voucher && !a.voided);
      if (!account || account.value.kind !== 'debit' || account.value.archived) throw Error('Selecciona una cuenta de débito activa para los vales.');
    }
    const tandas = payload.tandas ?? previous?.tandas;
    if (tandas) {
      if (new Set(tandas.map(t => t.id)).size !== tandas.length) throw Error('Hay tandas repetidas.');
      tandas.forEach(t => tandaSchedule(t));
    }
    const next: Income = tandas ? { ...payload, tandas } : payload;
    return this.checked([{ entityType: 'income', entityId: live(this.portfolio.incomes)[0]?.id ?? '11111111-1111-4111-8111-111111111111', payload: next, voided: false }]);
  }
  // Alta o edición de una tanda; vive dentro de la configuración de ingresos.
  saveTanda(payload: Omit<Tanda, 'id'>, id?: string): Change[] {
    const income: Income = live(this.portfolio.incomes)[0]?.value ?? { income15Cents: 0, incomeEndCents: 0, expensesCents: 0, reserveCents: 0, payrollAccountId: null };
    const tandas = income.tandas ?? [];
    if (id && !tandas.some(t => t.id === id)) throw Error('La tanda no existe.');
    const tanda: Tanda = { ...payload, id: id ?? this.context.newId(), name: payload.name.trim() };
    if (!tanda.name) throw Error('Captura el nombre de la tanda.');
    return this.saveIncome({ ...income, tandas: id ? tandas.map(t => t.id === id ? tanda : t) : [...tandas, tanda] });
  }
  // El cobro de tu turno lo confirmas tú: se deposita en la cuenta de nómina el día del turno.
  async receiveTandaPayout(tandaId: string, amountCents?: number): Promise<Change[]> {
    const config = live(this.portfolio.incomes)[0]?.value, tanda = config?.tandas?.find(t => t.id === tandaId);
    const account = this.portfolio.cashAccounts.find(a => a.id === config?.payrollAccountId && !a.voided);
    if (!tanda) throw Error('La tanda no existe.');
    if (!account || account.value.kind !== 'debit' || account.value.archived) throw Error('Vincula primero una cuenta de débito de nómina en Preferencias.');
    const round = tandaSchedule(tanda).find(r => r.number === tanda.turn)!;
    if (round.date > this.context.today) throw Error('Todavía no llega tu turno de cobro.');
    const amount = amountCents ?? round.payoutCents;
    if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('Captura un cobro mayor a cero.');
    const id = await stableId('tandaPayout:' + tanda.id);
    const entry: CashEntry = { accountId: account.id, toAccountId: null, cardMovementId: null, date: round.date, amountCents: amount, kind: 'income', categoryId: null, description: `Cobro de tanda ${tanda.name}` };
    return this.checked([{ entityType: 'cashEntry', entityId: id, payload: entry, voided: false }]);
  }
  // Confirma el ingreso real de la quincena: lo marca como recibido en el presupuesto y lo abona a la cuenta de nómina.
  async receivePayroll(payday: string, amountCents: number, receivedDate = payday > this.context.today ? this.context.today : payday): Promise<Change[]> {
    const config = live(this.portfolio.incomes)[0]?.value, accountId = config?.payrollAccountId ?? null;
    const account = this.portfolio.cashAccounts.find(a => a.id === accountId && !a.voided);
    if (!config || !account || account.value.kind !== 'debit' || account.value.archived) throw Error('Vincula primero una cuenta de débito de nómina en Preferencias.');
    if (paydayFor(payday) !== payday || receivedDate < payrollReceiptDate(payday) || receivedDate > this.context.today)
      throw Error('La fecha de depósito debe ser el viernes de adelanto o una fecha posterior que ya haya ocurrido.');
    if (receivedDate < account.value.openingDate) throw Error('La fecha del depósito no puede ser anterior a la fecha inicial de la cuenta.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw Error('Captura un ingreso mayor a cero.');
    const saved = live(this.portfolio.budgets).find(b => b.value.payday === payday)?.value;
    const budget: Budget = { payday, expectedIncomeCents: saved?.expectedIncomeCents ?? (civilDate(payday).day === 15 ? config.income15Cents : config.incomeEndCents),
      receivedIncomeCents: amountCents, expensesCents: saved?.expensesCents ?? config.expensesCents, reserveCents: saved?.reserveCents ?? config.reserveCents, note: saved?.note ?? '' };
    const existing = live(this.portfolio.cashEntries).filter(e => !isScheduledDeposit(this.portfolio, e.id) && e.value.accountId === account.id && e.value.kind === 'income' &&
      (e.value.payrollPayday === payday || e.value.date === receivedDate || e.value.date === payday));
    if (existing.length > 1) throw Error('Hay varios ingresos de esa fecha en la cuenta de nómina. Corrígelos desde Cuentas.');
    const entryId = existing[0]?.id ?? await stableId('payroll:' + account.id + ':' + payday);
    const entry: CashEntry = { accountId: account.id, toAccountId: null, cardMovementId: null, date: receivedDate, payrollPayday: payday, amountCents, kind: 'income', categoryId: null,
      description: existing[0]?.value.description ?? 'Ingreso de nómina' };
    const changes: Change[] = [
      { entityType: 'budget', entityId: live(this.portfolio.budgets).find(b => b.value.payday === payday)?.id ?? this.context.newId(), payload: budget, voided: false },
      { entityType: 'cashEntry', entityId: entryId, payload: entry, voided: false },
    ];
    // Los vales se abonan a su propia cuenta y no forman parte del ingreso del presupuesto.
    const voucherAccount = this.portfolio.cashAccounts.find(a => a.id === config.voucherAccountId && !a.voided);
    if ((config.voucherCents ?? 0) > 0 && voucherAccount && voucherAccount.value.kind === 'debit' && !voucherAccount.value.archived) {
      const prior = live(this.portfolio.cashEntries).filter(e => e.value.accountId === voucherAccount.id && e.value.kind === 'income' &&
        (e.value.payrollPayday === payday || e.value.date === receivedDate || e.value.date === payday));
      if (prior.length > 1) throw Error('Hay varios ingresos de esa fecha en la cuenta de vales. Corrígelos desde Cuentas.');
      changes.push({ entityType: 'cashEntry', entityId: prior[0]?.id ?? await stableId('voucher:' + voucherAccount.id + ':' + payday),
        payload: { accountId: voucherAccount.id, toAccountId: null, cardMovementId: null, date: receivedDate, payrollPayday: payday,
          amountCents: prior[0]?.value.amountCents ?? config.voucherCents!, kind: 'income', categoryId: null,
          description: prior[0]?.value.description ?? 'Vales de despensa' }, voided: false });
    }
    // Aportaciones de tandas: cargo automático desde la cuenta de nómina; si ya existe (o la anulaste) no se vuelve a crear.
    for (const tanda of config.tandas ?? []) {
      if (tanda.archived) continue;
      const round = tandaSchedule(tanda).find(r => r.date === payday);
      if (!round) continue;
      const id = await stableId(`tandaPay:${tanda.id}:${payday}`);
      if (this.portfolio.cashEntries.some(e => e.id === id)) continue;
      changes.push({ entityType: 'cashEntry', entityId: id, voided: false, payload: { accountId: account.id, toAccountId: null, cardMovementId: null, date: receivedDate,
        amountCents: round.contributionCents, kind: 'expense', categoryId: null, description: `Tanda ${tanda.name} · aportación ${round.number}/${tanda.participants}` } });
    }
    return this.checked(changes);
  }
  saveBudget(payload: Budget): Change[] { return this.checked([{ entityType: 'budget', entityId: live(this.portfolio.budgets).find(b => b.value.payday === payload.payday)?.id ?? this.context.newId(), payload, voided: false }]); }
  reminders(payload: ReminderPreferences): Change[] { return this.checked([{ entityType: 'reminderPreferences', entityId: live(this.portfolio.reminderPreferences)[0]?.id ?? '22222222-2222-4222-8222-222222222222', payload, voided: false }]); }
  dismissReminder(payload: ReminderState): Change[] { return this.checked([{ entityType: 'reminderState', entityId: live(this.portfolio.reminderStates).find(r => r.value.reminderKey === payload.reminderKey)?.id ?? this.context.newId(), payload, voided: false }]); }

  private saveExtension<K extends FinancialEntityType>(entityType: K, payload: EntityPayloads[K], id?: string): Change[] {
    if (id) record(this.portfolio[extensionTable(entityType)] as readonly FinancialRecord<EntityPayloads[K]>[], id);
    return this.checked([{ entityType, entityId: id ?? this.context.newId(), payload, voided: false } as Change]);
  }
  saveCategory(payload: Category, id?: string) { return this.saveExtension('category', { ...payload, name: payload.name.trim() }, id); }
  saveCategoryRule(payload: CategoryRule, id?: string) { return this.saveExtension('categoryRule', { ...payload, contains: payload.contains.trim() }, id); }
  async setCategory(movementId: string, categoryId: string | null): Promise<Change[]> {
    const movement = record(this.portfolio.movements, movementId);
    if (movement.value.kind === 'payment') throw Error('Los pagos no son gastos nuevos.');
    const existing = this.portfolio.classifications.find(r => r.value.movementId === movementId);
    if (categoryId === null) return existing && !existing.voided ? this.checked([{ entityType: 'classification', entityId: existing.id, payload: existing.value, voided: true }]) : [];
    if (record(this.portfolio.categories, categoryId).value.archived && existing?.value.categoryId !== categoryId) throw Error('Selecciona una categoría activa.');
    return this.checked([{ entityType: 'classification', entityId: existing?.id ?? await stableId('classification:' + movementId), payload: { movementId, categoryId }, voided: false }]);
  }
  async saveCategoryBudget(payload: CategoryBudget): Promise<Change[]> {
    return this.checked([{ entityType: 'categoryBudget', entityId: this.portfolio.categoryBudgets.find(b => b.value.categoryId === payload.categoryId && b.value.payday === payload.payday)?.id ?? await stableId('category-budget:' + payload.categoryId + ':' + payload.payday), payload, voided: false }]);
  }
  saveRecurrence(payload: Recurrence, id?: string) {
    if (record(this.portfolio.cards, payload.cardId).value.archived) throw Error('Selecciona una tarjeta activa.');
    if (payload.startDate < latestBalance(this.portfolio, payload.cardId).value.date) throw Error('La recurrencia debe empezar desde el último saldo bancario.');
    return this.saveExtension('recurrence', { ...payload, description: payload.description.trim() }, id);
  }
  async prepareRecurrences(through: string): Promise<Change[]> {
    if (through > addMonths(this.context.today, 120)) throw Error('Las propuestas admiten hasta diez años de proyección.');
    const changes: Change[] = [];
    for (const recurrence of live(this.portfolio.recurrences)) {
      const r = recurrence.value;
      if (!r.enabled || record(this.portfolio.cards, r.cardId).value.archived) continue;
      const base = latestBalance(this.portfolio, r.cardId).value.date;
      for (const date of recurrenceDates(r, base, through)) {
        if (this.portfolio.occurrences.some(o => o.value.recurrenceId === recurrence.id && o.value.date === date)) continue;
        const movementId = await stableId('recurring-movement:' + recurrence.id + ':' + date);
        if (this.portfolio.movements.some(m => m.id === movementId)) continue;
        if (live(this.portfolio.closures).some(c => c.value.cardId === r.cardId && c.value.from <= date && c.value.to >= date)) continue;
        changes.push({ entityType: 'movement', entityId: movementId, payload: { cardId: r.cardId, date, amountCents: r.amountCents, kind: r.kind, description: r.description,
          scheduled: true, reconciled: false, statementId: null, allocations: [], importReference: null, recordedAt: date + 'T00:00:00.000Z', legacyOrdinal: null }, voided: false });
        changes.push({ entityType: 'occurrence', entityId: await stableId('occurrence:' + recurrence.id + ':' + date), payload: { recurrenceId: recurrence.id, date, movementId }, voided: false });
        if (r.categoryId !== null) changes.push({ entityType: 'classification', entityId: await stableId('classification:' + movementId), payload: { movementId, categoryId: r.categoryId }, voided: false });
        if (changes.length > 3000) throw Error('Hay demasiadas propuestas. Acorta el horizonte o registra una fecha de inicio más reciente.');
      }
    }
    return this.checked(changes);
  }
  saveCashAccount(payload: CashAccount, id?: string) { return this.saveExtension('cashAccount', { ...payload, name: payload.name.trim() }, id); }
  // Ajusta el saldo registrado al saldo real del banco con un movimiento de diferencia, sin reescribir el historial.
  reconcileCashAccount(accountId: string, realCents: number): Change[] {
    const account = record(this.portfolio.cashAccounts, accountId);
    if (account.value.archived) throw Error('Selecciona una cuenta activa.');
    if (!Number.isSafeInteger(realCents) || realCents < 0) throw Error('Captura el saldo real de la cuenta.');
    const today = this.context.today, diff = realCents - cashBalance(this.portfolio, accountId, today);
    if (today < account.value.openingDate) throw Error('La fecha de hoy es anterior al saldo inicial de la cuenta.');
    if (diff === 0) throw Error('El saldo registrado ya coincide con el saldo real.');
    return this.saveCashEntry({ accountId, toAccountId: null, cardMovementId: null, date: today, amountCents: Math.abs(diff), kind: diff > 0 ? 'income' : 'expense',
      description: 'Ajuste de conciliación', categoryId: null });
  }
  saveCashEntry(payload: CashEntry, id?: string) {
    if (id && isScheduledDeposit(this.portfolio, id)) throw Error('Edita este depósito desde Ingresos programados.');
    if (id && record(this.portfolio.cashEntries, id).value.kind === 'cardPayment') throw Error('El pago vinculado conserva ambos saldos. Anúlalo desde Cuentas antes de registrarlo de nuevo.');
    if (record(this.portfolio.cashAccounts, payload.accountId).value.archived || (payload.toAccountId && record(this.portfolio.cashAccounts, payload.toAccountId).value.archived)) throw Error('Selecciona cuentas activas.');
    return this.saveExtension('cashEntry', { ...payload, description: payload.description.trim() }, id);
  }
  payCardFromAccount(accountId: string, cardId: string, date: string, amountCents: number, description: string): Change[] {
    if (record(this.portfolio.cashAccounts, accountId).value.archived || date > this.context.today) throw Error('Selecciona una cuenta activa y una fecha de pago real.');
    const changes = this.recordMovement({ cardId, date, amountCents, description, kind: 'payment', statementId: null, allocations: [] });
    const movement = changes.find(c => c.entityType === 'movement')!;
    changes.push({ entityType: 'cashEntry', entityId: this.context.newId(), payload: { accountId, toAccountId: null, cardMovementId: movement.entityId, date, amountCents, description: description.trim(), kind: 'cardPayment', categoryId: null }, voided: false });
    return this.checked(changes);
  }
  saveSavingsGoal(payload: SavingsGoal, id?: string) {
    if (id && record(this.portfolio.savingsGoals, id).value.accountId !== payload.accountId && goalSaved(this.portfolio, id, this.context.today) !== 0) throw Error('Libera la reserva antes de cambiar la cuenta de la meta.');
    if (record(this.portfolio.cashAccounts, payload.accountId).value.archived) throw Error('Selecciona una cuenta activa.');
    return this.saveExtension('savingsGoal', { ...payload, name: payload.name.trim() }, id);
  }
  saveSavingsEntry(payload: SavingsEntry, id?: string) {
    if (record(this.portfolio.savingsGoals, payload.goalId).value.archived) throw Error('Reactiva la meta para modificar su reserva.');
    return this.saveExtension('savingsEntry', { ...payload, description: payload.description.trim() }, id);
  }
  saveVocalGroup(payload: VocalGroup, id?: string) { return this.saveExtension('vocalGroup', { ...payload, name: payload.name.trim(), cycle: payload.cycle.trim() }, id); }
  saveVocalStudent(payload: VocalStudent, id?: string) {
    const name = payload.name.trim();
    if (record(this.portfolio.vocalGroups, payload.groupId).value.archived) throw Error('Reactiva el grupo para modificar sus alumnos.');
    if (payload.joinedDate > this.context.today) throw Error('El alta del alumno no puede ser futura.');
    if (payload.leftDate !== null && (payload.leftDate < payload.joinedDate || payload.leftDate > this.context.today)) throw Error('Revisa la fecha de baja.');
    const key = name.toLocaleLowerCase('es-MX');
    if (live(this.portfolio.vocalStudents).some(s => s.id !== id && s.value.groupId === payload.groupId && s.value.name.trim().toLocaleLowerCase('es-MX') === key && s.value.leftDate === null)) throw Error('Ya hay un alumno activo con ese nombre en el grupo.');
    return this.saveExtension('vocalStudent', { ...payload, name }, id);
  }
  // quotaCents null reparte la meta entre los alumnos activos del grupo y redondea hacia arriba.
  saveVocalEvent(input: Omit<VocalEvent, 'quotaCents'> & { quotaCents: number | null }, id?: string) {
    const group = record(this.portfolio.vocalGroups, input.groupId);
    if (group.value.archived) throw Error('Reactiva el grupo para crear o modificar eventos.');
    if (id && record(this.portfolio.vocalEvents, id).value.groupId !== input.groupId) throw Error('Un evento no cambia de grupo.');
    if (input.accountId !== null && record(this.portfolio.cashAccounts, input.accountId).value.archived) throw Error('Selecciona una cuenta activa.');
    const active = live(this.portfolio.vocalStudents).filter(s => s.value.groupId === input.groupId && s.value.leftDate === null).length;
    const quotaCents = input.quotaCents ?? suggestedQuota(input.goalCents, active);
    if (!Number.isSafeInteger(quotaCents) || quotaCents < 1) throw Error('Captura una cuota válida.');
    if (input.settled && !(id && record(this.portfolio.vocalEvents, id).value.settled)) {
      if (!id) throw Error('Crea el evento antes de liquidarlo.');
      const left = vocalEventSummary(this.portfolio, id, this.context.today).toDeliverCents;
      if (left > 0) throw Error('Registra la entrega del dinero recaudado antes de liquidar el evento.');
    }
    return this.saveExtension('vocalEvent', { ...input, quotaCents, name: input.name.trim() }, id);
  }
  setVocalExemption(eventId: string, studentId: string, reason: string) {
    const event = record(this.portfolio.vocalEvents, eventId), student = record(this.portfolio.vocalStudents, studentId);
    if (event.value.groupId !== student.value.groupId) throw Error('El alumno no pertenece al grupo del evento.');
    if (event.value.archived || event.value.settled) throw Error('Reabre el evento para modificar a sus alumnos.');
    if (live(this.portfolio.vocalPayments).some(x => x.value.eventId === eventId && x.value.studentId === studentId)) throw Error('Anula primero el pago de este alumno.');
    if (live(this.portfolio.vocalExemptions).some(x => x.value.eventId === eventId && x.value.studentId === studentId)) throw Error('El alumno ya está marcado como exento en este evento.');
    return this.saveExtension('vocalExemption', { eventId, studentId, reason: reason.trim() });
  }
  recordVocalDelivery(payload: VocalDelivery, id?: string) {
    const event = record(this.portfolio.vocalEvents, payload.eventId);
    if (event.value.archived || event.value.settled) throw Error('Reabre el evento para registrar o modificar entregas.');
    if (payload.date > this.context.today) throw Error('Registra la fecha real de la entrega.');
    const summary = vocalEventSummary(this.portfolio, payload.eventId, this.context.today);
    const others = summary.deliveries.filter(x => x.value.method === payload.method && x.id !== id).reduce((t, x) => t + x.value.amountCents, 0);
    const available = (payload.method === 'cash' ? summary.cashCents : summary.transferCents) - others;
    if (payload.amountCents > available) throw Error(`Solo hay $${(Math.max(0, available) / 100).toFixed(2)} recaudados en ${payload.method === 'cash' ? 'efectivo' : 'transferencia'} por entregar.`);
    return this.saveExtension('vocalDelivery', { ...payload, note: payload.note.trim() }, id);
  }
  recordVocalPayment(payload: VocalPayment, id?: string) {
    const event = record(this.portfolio.vocalEvents, payload.eventId), student = record(this.portfolio.vocalStudents, payload.studentId);
    if (event.value.groupId !== student.value.groupId) throw Error('El alumno no pertenece al grupo del evento.');
    if (event.value.archived || event.value.settled) throw Error('Reabre el evento para registrar o modificar pagos.');
    if (payload.date > this.context.today) throw Error('Registra la fecha real en que recibiste el pago.');
    if (live(this.portfolio.vocalExemptions).some(x => x.value.eventId === payload.eventId && x.value.studentId === payload.studentId)) throw Error('Quita la exención del alumno para registrarle un pago.');
    if (!id && live(this.portfolio.vocalPayments).some(x => x.value.eventId === payload.eventId && x.value.studentId === payload.studentId)) throw Error('Ese alumno ya tiene un pago en este evento. Edítalo o anúlalo antes de registrar otro.');
    return this.saveExtension('vocalPayment', { ...payload, note: payload.note.trim() }, id);
  }
  voidExtension(entityType: FinancialEntityType, id: string): Change[] {
    if (entityType === 'cashEntry' && isScheduledDeposit(this.portfolio, id)) throw Error('Deshaz la recepción desde Ingresos programados.');
    const allowed = ['categoryRule', 'categoryBudget', 'cashEntry', 'savingsEntry', 'vocalPayment', 'vocalExemption', 'vocalDelivery'];
    if (!allowed.includes(entityType)) throw Error('Este registro se archiva para conservar sus relaciones.');
    const row = record(this.portfolio[extensionTable(entityType)] as readonly FinancialRecord<EntityPayloads[FinancialEntityType]>[], id);
    const changes: Change[] = [{ entityType, entityId: id, payload: row.value, voided: true } as Change];
    if (entityType === 'cashEntry' && 'cardMovementId' in row.value && row.value.cardMovementId !== null) {
      const m = record(this.portfolio.movements, row.value.cardMovementId as string); this.editableDate(m.value.cardId, m.value.date);
      if (m.value.reconciled || this.portfolio.balances.some(b => b.value.includedMovementIds.includes(m.id))) throw Error('El pago conciliado conserva su historial.');
      changes.push({ entityType: 'movement', entityId: m.id, payload: m.value, voided: true });
    }
    return this.checked(changes);
  }
  restoreCashEntry(id: string): Change[] {
    const row = record(this.portfolio.cashEntries, id);
    if (!row.voided) throw Error('El movimiento de cuenta ya está vigente.');
    const changes: Change[] = [{ entityType: 'cashEntry', entityId: id, payload: row.value, voided: false }];
    if (row.value.cardMovementId !== null) {
      const m = record(this.portfolio.movements, row.value.cardMovementId);this.editableDate(m.value.cardId, m.value.date);
      if (m.value.reconciled || this.portfolio.balances.some(b => b.value.includedMovementIds.includes(m.id))) throw Error('El pago conciliado conserva su historial.');
      changes.push({ entityType: 'movement', entityId: m.id, payload: m.value, voided: false });
    }
    return this.checked(changes);
  }

  async closePeriod(cardId: string, from: string, to: string, bankDebtCents: number | null, bankAvailableCents: number | null): Promise<Change[]> {
    const { fingerprintInput, ...values } = periodReport(this.portfolio, cardId, from, to, this.context.today);
    return this.checked([{ entityType: 'closure', entityId: this.context.newId(), payload: { ...values, bankDebtCents, bankAvailableCents,
      historyHash: await sha256(fingerprintInput), recordedAt: this.context.now, legacyOrdinal: null }, voided: false }]);
  }
  reopenPeriod(id: string): Change[] { const c = record(this.portfolio.closures, id); return this.checked([{ entityType: 'closure', entityId: id, payload: c.value, voided: true }]); }
}
import { amortize } from '@paymentplan/domain';
const domainAmortization = { amortize };

import { entityTables as extensionTableMap } from '@paymentplan/domain';
function extensionTable(type: FinancialEntityType) { return extensionTableMap[type]; }
async function stableId(input: string): Promise<string> {
  const hash = await sha256(input); return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-5' + hash.slice(13, 16) + '-8' + hash.slice(17, 20) + '-' + hash.slice(20, 32);
}
