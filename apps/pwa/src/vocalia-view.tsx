import { useState } from 'react';
import type { VaultSession } from '@paymentplan/application';
import { live, vocalEventSummary, vocalPendingReport, vocalSummaryText, vocalView } from '@paymentplan/domain';
import type { Change, VocalEventSummary, VocalGroupView } from '@paymentplan/domain';
import { Dialog, Field, MoneyField, SelectField, csvCell, download, money, optionalMoney, parseMoney, shortDate, str } from './ui.tsx';

type Act = (prepare: () => Change[] | Promise<Change[]>) => void;
type Editing = { kind: 'group'; id?: string } | { kind: 'event'; id?: string } | { kind: 'student'; id: string } | { kind: 'payment'; eventId: string; studentId: string; id?: string }
  | { kind: 'exempt'; eventId: string; studentId: string } | { kind: 'delivery'; eventId: string; id?: string };
const methodLabel = { cash: 'Efectivo', transfer: 'Transferencia' } as const;
const defaultCycle = (today: string) => { const y = Number(today.slice(0, 4)), start = Number(today.slice(5, 7)) >= 8 ? y : y - 1; return `${start}-${start + 1}`; };

// Vocalía: cuotas de padres por grupo y evento. El dinero es de terceros y no entra a Presupuesto ni al saldo libre.
export function VocaliaView({ session, today, busy, blocked, act }: { session: VaultSession; today: string; busy: boolean; blocked: boolean; act: Act }) {
  const p = session.portfolio, groups = vocalView(p, today), [selected, setSelected] = useState(''), [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState<string | null>(null), [showArchived, setShowArchived] = useState(false), [message, setMessage] = useState('');
  const [view, setView] = useState<'events' | 'students'>('events');
  const [eventSearch, setEventSearch] = useState(''), [eventFilter, setEventFilter] = useState('active');
  const [studentSearch, setStudentSearch] = useState(''), [studentFilter, setStudentFilter] = useState('all'), [page, setPage] = useState(1);
  const [tab, setTab] = useState('collection');
  const cmd = () => session.commands(today), off = busy || blocked;
  const visible = groups.filter(g => showArchived || !g.value.archived), group = visible.find(g => g.id === selected) ?? visible[0];
  const accounts = live(p.cashAccounts).filter(a => !a.value.archived);
  const done = (changes: Change[]) => { setEditing(null); return changes; };
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setMessage(`${label} copiado. Pégalo en el chat del grupo.`); } catch { setMessage('No se pudo copiar. Selecciona y copia el texto manualmente.'); }
  };
  const heldByAccount = accounts.map(a => ({ name: a.value.name, cents: live(p.vocalEvents).filter(e => e.value.accountId === a.id && !e.value.settled).reduce((t, e) => t + vocalEventSummary(p, e.id, today).transferHeldCents, 0) })).filter(x => x.cents > 0);
  const matches = (name: string, query: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').includes(query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es'));
  const events = (group?.events ?? []).filter(e => matches(e.value.name, eventSearch) && (eventFilter === 'all' || (eventFilter === 'settled' ? e.value.settled : !e.value.settled)));
  const current = events.find(e => e.id === open) ?? events[0];
  const paginate = <T,>(rows: readonly T[]) => rows.slice((Math.min(page, Math.max(1, Math.ceil(rows.length / 10))) - 1) * 10, Math.min(page, Math.max(1, Math.ceil(rows.length / 10))) * 10);
  const pager = (count: number) => { const pages = Math.max(1, Math.ceil(count / 10)), at = Math.min(page, pages); return <div className="vocal-pagination"><span>{count} registros · Página {at} de {pages}</span><button className="secondary" disabled={at <= 1} onClick={() => setPage(at - 1)}>Anterior</button><button className="secondary" disabled={at >= pages} onClick={() => setPage(at + 1)}>Siguiente</button></div>; };
  const roster = (group?.students ?? []).filter(s => matches(s.value.name, studentSearch) && (studentFilter === 'all' || (studentFilter === 'inactive' ? s.value.leftDate !== null : s.value.leftDate === null)));
  const collection = (e: VocalEventSummary) => e.students.filter(s => matches(s.name, studentSearch) && (studentFilter === 'all' || (studentFilter === 'pending' ? s.pendingCents > 0 : studentFilter === 'partial' ? s.paidCents > 0 && s.pendingCents > 0 : studentFilter === 'paid' ? s.owed && s.pendingCents === 0 : !s.owed)));
  const searchStudents = <div className="vocal-toolbar"><label className="field"><span>Buscar alumno</span><input type="search" value={studentSearch} onChange={e => { setStudentSearch(e.target.value); setPage(1); }} /></label><label className="field"><span>Estado</span><select value={studentFilter} onChange={e => { setStudentFilter(e.target.value); setPage(1); }}><option value="all">Todos</option>{view === 'students' ? <><option value="active">Activos</option><option value="inactive">Dados de baja</option></> : <><option value="pending">Con pendientes</option><option value="partial">Abonaron</option><option value="paid">Pagaron</option><option value="exempt">No participan / no aplica</option></>}</select></label></div>;
  const csv = (g: VocalGroupView, e: VocalEventSummary) => {
    const rows = [['Alumno', 'Estado', 'Cuota', 'Pagado', 'Pendiente', 'Método', 'Fecha de pago'], ...e.students.map(s => [s.name, !s.owed ? 'No aplica' : s.pendingCents === 0 ? 'Pagó' : s.paidCents > 0 ? 'Abonó' : 'Pendiente',
      s.owed ? (e.value.quotaCents / 100).toFixed(2) : '', (s.paidCents / 100).toFixed(2), (s.pendingCents / 100).toFixed(2), s.payments.map(x => methodLabel[x.value.method]).join(' / '), s.payments.map(x => x.value.date).join(' / ')])];
    download(`vocalia-${g.value.name}-${e.value.name}.csv`.replace(/[^\w.\-áéíóúñÁÉÍÓÚÑ]+/g, '_'), '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  };
  const groupForm = () => { const old = editing?.kind === 'group' && editing.id ? p.vocalGroups.find(g => g.id === editing.id)?.value : undefined;
    return <form key={editing?.kind === 'group' ? editing.id ?? 'new' : 'x'} className="form-grid" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget);
      act(() => done(cmd().saveVocalGroup({ name: str(d, 'name'), cycle: str(d, 'cycle'), color: old?.color ?? '#0067D8', archived: old?.archived ?? false }, old ? (editing as { id: string }).id : undefined))); }}>
      <Field label="Grupo" name="name" value={old?.name} hint="Ej. 3° A, Primaria." /><Field label="Ciclo escolar" name="cycle" value={old?.cycle ?? defaultCycle(today)} />
      <div className="inline-actions"><button className="primary" disabled={off}>Guardar grupo</button><button type="button" className="text-button" onClick={() => setEditing(null)}>Cancelar</button></div></form>; };
  const eventForm = (g: VocalGroupView) => { const old = editing?.kind === 'event' && editing.id ? p.vocalEvents.find(e => e.id === editing.id)?.value : undefined, active = g.students.filter(s => s.value.leftDate === null).length;
    return <form key={editing?.kind === 'event' ? editing.id ?? 'new' : 'x'} className="form-grid" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget);
      act(() => done(cmd().saveVocalEvent({ groupId: g.id, name: str(d, 'name'), date: str(d, 'date'), goalCents: parseMoney(d.get('goal')), quotaCents: optionalMoney(d, 'quota'), accountId: str(d, 'account') || null,
        settled: old?.settled ?? false, archived: old?.archived ?? false }, old ? (editing as { id: string }).id : undefined))); }}>
      <Field label="Evento" name="name" value={old?.name} hint="Ej. Posada, Día del niño, Material." /><Field label="Fecha del evento" name="date" type="date" value={old?.date ?? today} hint="Los alumnos dados de alta después de esta fecha no deben cuota." />
      <MoneyField label="Meta total a recaudar" name="goal" value={old?.goalCents ?? null} />
      <MoneyField label="Cuota por alumno (opcional)" name="quota" required={false} value={old?.quotaCents ?? null} hint={`Déjala vacía para dividir la meta entre los ${active} alumnos activos y redondear hacia arriba.`} />
      <SelectField label="Cuenta donde recibes transferencias" name="account" value={old?.accountId ?? ''}><option value="">Sin cuenta (solo efectivo)</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.value.name}</option>)}</SelectField>
      <div className="inline-actions"><button className="primary" disabled={off}>Guardar evento</button><button type="button" className="text-button" onClick={() => setEditing(null)}>Cancelar</button></div></form>; };
  const paymentForm = (e: VocalEventSummary) => { if (editing?.kind !== 'payment' || editing.eventId !== e.id) return null; const student = e.students.find(s => s.id === editing.studentId), old = editing.id ? p.vocalPayments.find(x => x.id === editing.id)?.value : undefined;
    return <form key={editing.studentId + (editing.id ?? '')} className="form-grid" onSubmit={ev => { ev.preventDefault(); const d = new FormData(ev.currentTarget);
      act(() => done(cmd().recordVocalPayment({ eventId: e.id, studentId: editing.studentId, date: str(d, 'date'), amountCents: parseMoney(d.get('amount')), method: str(d, 'method') as 'cash' | 'transfer', note: str(d, 'note') }, editing.id))); }}>
      <p className="form-note">Pago de {student?.name}</p><Field label="Fecha real" name="date" type="date" value={old?.date ?? today} max={today} />
      <MoneyField label="Importe" name="amount" value={old?.amountCents ?? student?.pendingCents ?? e.value.quotaCents} />
      <SelectField label="Forma de pago" name="method" value={old?.method ?? 'cash'}><option value="cash">Efectivo</option><option value="transfer">Transferencia</option></SelectField>
      <Field label="Nota (opcional)" name="note" value={old?.note} required={false} />
      <div className="inline-actions"><button className="primary" disabled={off}>Guardar pago</button><button type="button" className="text-button" onClick={() => setEditing(null)}>Cancelar</button></div></form>; };
  const exemptForm = (e: VocalEventSummary) => { if (editing?.kind !== 'exempt' || editing.eventId !== e.id) return null; const student = e.students.find(s => s.id === editing.studentId);
    return <form key={'ex' + editing.studentId} className="form-grid" onSubmit={ev => { ev.preventDefault(); const d = new FormData(ev.currentTarget); act(() => done(cmd().setVocalExemption(e.id, editing.studentId, str(d, 'reason')))); }}>
      <p className="form-note">{student?.name} no cuenta para este evento: sale de pendientes y de la cuota esperada.</p>
      <Field label="Motivo (opcional)" name="reason" required={false} hint="Ej. No participa, pagó directo en dirección." />
      <div className="inline-actions"><button className="primary" disabled={off}>Marcar exento</button><button type="button" className="text-button" onClick={() => setEditing(null)}>Cancelar</button></div></form>; };
  const deliveryForm = (e: VocalEventSummary) => { if (editing?.kind !== 'delivery' || editing.eventId !== e.id) return null; const old = editing.id ? p.vocalDeliveries.find(x => x.id === editing.id)?.value : undefined;
    return <form key={'dl' + (editing.id ?? 'new')} className="form-grid" onSubmit={ev => { ev.preventDefault(); const d = new FormData(ev.currentTarget);
      act(() => done(cmd().recordVocalDelivery({ eventId: e.id, date: str(d, 'date'), amountCents: parseMoney(d.get('amount')), method: str(d, 'method') as 'cash' | 'transfer', note: str(d, 'note') }, editing.id))); }}>
      <Field label="Fecha de entrega" name="date" type="date" value={old?.date ?? today} max={today} /><MoneyField label="Importe entregado" name="amount" value={old?.amountCents ?? (e.cashInHandCents || e.transferHeldCents)} />
      <SelectField label="Entregado en" name="method" value={old?.method ?? (e.cashInHandCents > 0 ? 'cash' : 'transfer')}><option value="cash">Efectivo</option><option value="transfer">Transferencia desde tu cuenta</option></SelectField>
      <Field label="Nota (opcional)" name="note" value={old?.note} required={false} hint="Ej. Entregado a dirección, recibo 123." />
      <div className="inline-actions"><button className="primary" disabled={off}>Guardar entrega</button><button type="button" className="text-button" onClick={() => setEditing(null)}>Cancelar</button></div></form>; };
  const pay = (e: VocalEventSummary, studentId: string, cents: number, method: 'cash' | 'transfer') => act(() => cmd().recordVocalPayment({ eventId: e.id, studentId, date: today, amountCents: cents, method, note: '' }));
  return <>
    <section className="panel"><div className="section-heading"><div><h2>Vocalía</h2>
      <p className="caption">Cuotas de los padres por grupo y evento. Este dinero es de terceros: no entra a tu presupuesto y lo recibido por transferencia se descuenta de tu saldo disponible.</p></div>
      <button className="secondary" disabled={off} onClick={() => setEditing({ kind: 'group' })}>Nuevo grupo</button></div>
      {heldByAccount.map(h => <p className="alert" role="status" key={h.name}>En {h.name} hay {money(h.cents)} de cuotas recibidas por transferencia que no son tuyas.</p>)}
      {message && <p className="alert" role="status">{message}</p>}
      {groups.some(g => g.value.archived) && <label className="check"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /><span>Ver grupos archivados</span></label>}
      {visible.length > 0 && <div className="segmented" role="group" aria-label="Grupo">{visible.map(g => <button type="button" key={g.id} className={g.id === group?.id ? 'active' : ''} aria-pressed={g.id === group?.id} onClick={() => { setSelected(g.id); setEditing(null); setOpen(null); }}>{g.value.name}</button>)}</div>}
      {!visible.length && !editing && <p className="caption">Crea un grupo (por ejemplo «3° A», ciclo {defaultCycle(today)}) para empezar.</p>}</section>
    {group && <>
      <section className="panel"><div className="section-heading"><h2>{group.value.name}<small> · Ciclo {group.value.cycle}{group.value.archived && ' · Archivado'}</small></h2>
        <div className="row-actions"><button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'group', id: group.id })}>Editar</button>
          <button className="text-button" disabled={off} onClick={() => act(() => cmd().saveVocalGroup({ ...group.value, archived: !group.value.archived }, group.id))}>{group.value.archived ? 'Reactivar' : 'Archivar'}</button></div></div>
        <div className="segmented">{(['events', 'students'] as const).map(v => <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => { setView(v); setStudentFilter('all'); setStudentSearch(''); setPage(1); }}>{v === 'events' ? 'Eventos' : `Alumnos (${group.students.length})`}</button>)}</div>
        {view === 'students' && <div className="vocal-roster">{searchStudents}
          {!group.value.archived && <form className="form-grid" onSubmit={e => { e.preventDefault(); const form = e.currentTarget, names = [...new Set(str(new FormData(form), 'names').split('\n').map(n => n.trim()).filter(Boolean))];
            act(() => { const changes = names.flatMap(name => cmd().saveVocalStudent({ groupId: group.id, name, joinedDate: today, leftDate: null })); form.reset(); return changes; }); }}>
            <label className="field"><span>Agregar alumnos (uno por línea)</span><textarea name="names" rows={3} required /></label>
            <div className="inline-actions"><button className="secondary" disabled={off}>Agregar</button></div></form>}
          {paginate(roster).map(s => <div className="settings-row" key={s.id}><span>{s.value.name}<small>Alta {shortDate(s.value.joinedDate)}{s.value.leftDate && ` · Baja ${shortDate(s.value.leftDate)}`}</small></span>
            <div className="row-actions">{s.value.leftDate === null
              ? <button className="text-button" disabled={off} onClick={() => act(() => cmd().saveVocalStudent({ ...s.value, leftDate: today }, s.id))}>Dar de baja</button>
              : <button className="text-button" disabled={off} onClick={() => act(() => cmd().saveVocalStudent({ ...s.value, leftDate: null }, s.id))}>Reactivar</button>}</div></div>)}
          {pager(roster.length)}<p className="caption">Una baja no borra sus pagos. Un alumno dado de alta después de la fecha de un evento no debe cuota de ese evento, aunque puedes registrarle un pago.</p></div>}</section>
      {view === 'events' && <section className="panel"><div className="section-heading"><h2>Eventos</h2><button className="secondary" disabled={off || group.value.archived || !group.students.some(s => s.value.leftDate === null)} onClick={() => setEditing({ kind: 'event' })}>Nuevo evento</button></div>
        <div className="vocal-workspace"><aside className="vocal-events"><label className="field"><span>Buscar evento</span><input type="search" value={eventSearch} onChange={e => setEventSearch(e.target.value)} /></label><label className="field"><span>Mostrar eventos</span><select value={eventFilter} onChange={e => setEventFilter(e.target.value)}><option value="active">Activos</option><option value="settled">Liquidados</option><option value="all">Todos</option></select></label>{events.map(e => <button key={e.id} className={`vocal-event ${current?.id === e.id ? 'active' : ''}`} aria-pressed={current?.id === e.id} onClick={() => { setOpen(e.id); setPage(1); setStudentFilter('all'); setStudentSearch(''); setTab('collection'); }}><strong>{e.value.name}</strong><small>{shortDate(e.value.date)} · {e.value.settled ? 'Liquidado' : 'En cobranza'}</small><progress value={Math.min(e.collectedCents, e.expectedCents)} max={Math.max(e.expectedCents, 1)} /><span>{money(e.pendingCents)} por cobrar</span></button>)}{!events.length && <p className="caption">No hay eventos con estos filtros.</p>}</aside><div className="vocal-detail">
        {!group.events.length && !editing && <p className="caption">Aún no hay eventos en este grupo.</p>}
        {(current ? [current] : []).map(e => { const account = accounts.find(a => a.id === e.value.accountId), readOnly = e.value.settled || e.value.archived;
          return <article className="loan-card" key={e.id}><div className="section-heading"><h3>{e.value.name}<small> · {shortDate(e.value.date)}{e.value.settled && ' · Liquidado'}{e.overdue && !e.value.settled && ' · Con pendientes'}</small></h3>
            <div className="row-actions"><button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'event', id: e.id })}>Editar</button>
              <button className="text-button" onClick={() => act(() => cmd().saveVocalEvent({ ...e.value, settled: !e.value.settled }, e.id))} disabled={off || (!e.value.settled && e.toDeliverCents > 0)}>{e.value.settled ? 'Reabrir' : 'Marcar liquidado'}</button></div></div>
            <progress aria-label={'Avance de ' + e.value.name} value={Math.min(e.collectedCents, e.expectedCents)} max={Math.max(e.expectedCents, 1)} />
            <div className="focus-grid"><div><small>Recaudado</small><strong>{money(e.collectedCents)}</strong><small>meta {money(e.value.goalCents)}</small></div>
              <div><small>Falta por cobrar</small><strong className={e.pendingCents > 0 ? 'negative' : ''}>{money(e.pendingCents)}</strong><small>{e.paidCount} de {e.owedCount} alumnos pagaron</small></div>
              <div><small>Cuota por alumno</small><strong>{money(e.value.quotaCents)}</strong></div>
              <div><small>Efectivo en mano</small><strong>{money(e.cashInHandCents)}</strong>{e.transferHeldCents > 0 && <small>Transferencias {money(e.transferHeldCents)}{account && ` en ${account.value.name}`}</small>}</div>
              <div><small>Por entregar</small><strong className={e.toDeliverCents > 0 ? 'negative' : ''}>{money(e.toDeliverCents)}</strong><small>entregado {money(e.deliveredCents)}</small></div></div>
            {e.expectedCents < e.value.goalCents && <p className="caption">Con la cuota actual se cubre {money(e.expectedCents)} de la meta: faltan {money(e.value.goalCents - e.expectedCents)} (por altas, bajas o redondeo).</p>}
            <div className="segmented">{([['collection', 'Cobranza'], ['deliveries', 'Entregas'], ['summary', 'Resumen y reportes']] as const).map(([key, label]) => <button key={key} className={tab === key ? 'active' : ''} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
            {tab === 'summary' && <div className="inline-actions">
              <button className="text-button" onClick={() => void copy(vocalPendingReport(group.value, e), 'Listado de pendientes')}>Copiar pendientes</button>
              <button className="text-button" onClick={() => void copy(vocalSummaryText(group.value, e), 'Resumen')}>Copiar resumen del grupo</button>
              <button className="text-button" onClick={() => csv(group, e)}>Exportar CSV</button><pre className="vocal-summary">{vocalSummaryText(group.value, e)}</pre></div>}
            {tab === 'deliveries' && <div className="settings-block"><div className="section-heading"><h4>Entregas a dirección</h4>
              {!readOnly && <button className="secondary" disabled={off || e.toDeliverCents === 0} onClick={() => setEditing({ kind: 'delivery', eventId: e.id })}>Registrar entrega</button>}</div>
              {e.deliveries.map(x => <div className="settings-row" key={x.id}><span>{money(x.value.amountCents)} · {methodLabel[x.value.method]}<small>{shortDate(x.value.date)}{x.value.note && ` · ${x.value.note}`}</small></span>
                {!readOnly && <div className="row-actions"><button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'delivery', eventId: e.id, id: x.id })}>Editar</button>
                  <button className="text-button" disabled={off} onClick={() => act(() => cmd().voidExtension('vocalDelivery', x.id))}>Anular</button></div>}</div>)}
              {!readOnly && e.toDeliverCents > 0 && <p className="caption">Para liquidar el evento debes entregar todo lo recaudado ({money(e.toDeliverCents)} por entregar).</p>}</div>}
            {tab === 'collection' && <>{searchStudents}<div className="table-wrap"><table><thead><tr><th>Alumno</th><th>Estado</th><th className="numeric">Pagado</th><th>Acciones</th></tr></thead><tbody>
              {paginate(collection(e)).map(s => <tr key={s.id}><td data-label="Alumno">{s.name}</td>
                <td data-label="Estado">{s.exemption ? 'Exento' : !s.owed ? 'No aplica' : s.pendingCents === 0 ? 'Pagó' : s.paidCents > 0 ? `Abonó · debe ${money(s.pendingCents)}` : `Pendiente ${money(s.pendingCents)}`}{s.exemption?.value.reason && <small>{s.exemption.value.reason}</small>}{s.payments.map(x => <small key={x.id}>{shortDate(x.value.date)} · {methodLabel[x.value.method]}{x.value.note && ` · ${x.value.note}`}</small>)}</td>
                <td className="numeric" data-label="Pagado">{money(s.paidCents)}</td>
                <td data-label="Acciones">{!readOnly && !s.exemption && s.pendingCents > 0 && <button className="secondary" disabled={off} onClick={() => setEditing({ kind: 'payment', eventId: e.id, studentId: s.id, ...(s.payments[0] ? { id: s.payments[0].id } : {}) })}>{s.payments.length ? 'Actualizar pago' : 'Registrar pago'}</button>}<details className="vocal-actions"><summary>Más acciones</summary><div className="row-actions">{!readOnly && (s.exemption
                  ? <button className="text-button" disabled={off} onClick={() => act(() => cmd().voidExtension('vocalExemption', s.exemption!.id))}>Quitar exención</button>
                  : s.owed && s.pendingCents > 0 && s.paidCents === 0
                  ? <><button className="text-button" disabled={off} onClick={() => pay(e, s.id, s.pendingCents, 'cash')}>Pagó en efectivo</button><button className="text-button" disabled={off} onClick={() => pay(e, s.id, s.pendingCents, 'transfer')}>Pagó por transferencia</button>
                    <button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'payment', eventId: e.id, studentId: s.id })}>Otro importe</button>
                    <button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'exempt', eventId: e.id, studentId: s.id })}>No participa / pagó en dirección</button></>
                  : s.payments.length ? s.payments.map(x => <span key={x.id}><button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'payment', eventId: e.id, studentId: s.id, id: x.id })}>Editar pago</button>
                    <button className="text-button" disabled={off} onClick={() => act(() => cmd().voidExtension('vocalPayment', x.id))}>Anular</button></span>)
                  : <button className="text-button" disabled={off} onClick={() => setEditing({ kind: 'payment', eventId: e.id, studentId: s.id })}>Registrar pago</button>)}</div></details></td></tr>)}
            </tbody></table></div>{pager(collection(e).length)}</>}</article>; })}</div></div></section>}</>}
    {editing && <Dialog className="vocal-editor" title={editing.kind === 'group' ? 'Grupo escolar' : editing.kind === 'event' ? 'Evento escolar' : editing.kind === 'payment' ? 'Registrar / editar pago' : editing.kind === 'delivery' ? 'Entrega a dirección' : 'Participación del alumno'} close={() => setEditing(null)}>
      {editing.kind === 'group' ? groupForm() : editing.kind === 'event' && group ? eventForm(group) : (() => { const e = 'eventId' in editing ? group?.events.find(e => e.id === editing.eventId) : undefined; return e ? <>{paymentForm(e)}{exemptForm(e)}{deliveryForm(e)}</> : null; })()}
    </Dialog>}
  </>;
}
