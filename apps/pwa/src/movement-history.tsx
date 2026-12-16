import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Portfolio } from '@paymentplan/domain';
import { addDays } from '@paymentplan/domain';
import { Dialog, csvCell, download, money, shortDate } from './ui.tsx';

const types = {
  income: ['Ingreso', '↓'], expense: ['Gasto', '↑'], transfer: ['Transferencia', '⇄'],
  cardPayment: ['Pago a tarjeta', '↗'], payment: ['Pago', '↓'], interest: ['Interés', '%'], fee: ['Comisión', '•'],
} as const;
export function MovementType({ kind }: { kind: keyof typeof types }) {
  return <span className={`movement-type movement-type-${kind}`}><span aria-hidden="true">{types[kind][1]}</span> {types[kind][0]}</span>;
}
export function MovementActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><button className="icon-button" aria-label="Acciones del movimiento" onClick={() => setOpen(true)}>⋯</button>
    {open && <Dialog title="Acciones del movimiento" close={() => setOpen(false)}><div className="inline-actions" onClick={e => { if ((e.target as HTMLElement).closest('button')) setOpen(false); }}>{children}</div></Dialog>}</>;
}
export const historyPageSize = 20;
export const linkedHistoryId = () => new URLSearchParams(location.hash.split('?')[1]).get('registro') ?? '';
export function HistoryPagination({ count, page, change }: { count: number; page: number; change: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(count / historyPageSize));
  return <div className="inline-actions"><span role="status">{count} resultados · Página {page} de {pages}</span>
    <button className="secondary" disabled={page <= 1} onClick={() => change(page - 1)}>Anterior</button>
    <button className="secondary" disabled={page >= pages} onClick={() => change(page + 1)}>Siguiente</button></div>;
}
export const signedMoney = (amount: number) => (amount < 0 ? '−' : amount > 0 ? '+' : '') + money(Math.abs(amount));
export function exportHistory(name: string, headings: string[], rows: string[][]) {
  download(name + '.csv', '\ufeff' + [headings, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}

export function AccountHistory({ p, today, edit, remove, restore, disabled }: { p: Portfolio; today: string; edit: (id: string) => void; remove: (id: string) => void; restore: (id: string) => void; disabled: boolean }) {
  const month = today.slice(0, 8) + '01';
  const [account, setAccount] = useState(''), [query, setQuery] = useState(''), [kind, setKind] = useState(''), [status, setStatus] = useState('');
  const [from, setFrom] = useState(month), [to, setTo] = useState(today), [page, setPage] = useState(1);
  const [detail, setDetail] = useState(linkedHistoryId);
  const selected = p.cashEntries.find(row => row.id === detail);
  const accountName = (id: string | null) => p.cashAccounts.find(a => a.id === id)?.value.name ?? '';
  const full = p.cashEntries.toSorted((a, b) => b.value.date.localeCompare(a.value.date) || a.id.localeCompare(b.id));
  const rows = full.filter(({ value: v, voided }) => (!account || v.accountId === account || v.toAccountId === account)
    && (!kind || v.kind === kind) && (!status || voided === (status === 'voided'))
    && (!from || v.date >= from) && (!to || v.date <= to)
    && [v.description, accountName(v.accountId), accountName(v.toAccountId)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const at = Math.min(page, Math.max(1, Math.ceil(rows.length / historyPageSize)));
  const active = rows.filter(r => !r.voided && r.value.date <= today);
  const sign = (v: typeof full[number]['value']) => v.kind === 'transfer' ? !account ? 0 : v.toAccountId === account ? 1 : -1 : v.kind === 'income' ? 1 : -1;
  const incoming = active.reduce((sum, { value }) => sum + (sign(value) > 0 ? value.amountCents : 0), 0);
  const outgoing = active.reduce((sum, { value }) => sum + (sign(value) < 0 ? value.amountCents : 0), 0);
  const transfers = active.reduce((sum, { value }) => sum + (value.kind === 'transfer' ? value.amountCents : 0), 0);
  const filter = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };
  const range = (start: string, end: string) => { setFrom(start); setTo(end); setPage(1); };
  const exportRows = (items: typeof full, name: string) => exportHistory(name, ['Fecha', 'Cuenta origen', 'Cuenta destino', 'Tipo', 'Importe MXN', 'Descripción', 'Estado'], items.map(({ value: v, voided }) => [v.date, accountName(v.accountId), accountName(v.toAccountId), types[v.kind][0], (v.amountCents / 100).toFixed(2), v.description, voided ? 'Anulado' : 'Registrado']));
  const prevEnd = addDays(month, -1);
  return <section className="panel"><div className="section-heading"><h2>Historial de cuentas</h2></div>
    <div className="chip-row" aria-label="Periodo rápido" role="group">{[['Este mes', month, today], ['Mes anterior', prevEnd.slice(0, 8) + '01', prevEnd], ['30 días', addDays(today, -29), today], ['Todo', '', '']].map(([label, start, end]) =>
      <button key={label} className={`chip ${from === start && to === end ? 'active' : ''}`} aria-pressed={from === start && to === end} onClick={() => range(start!, end!)}>{label}</button>)}</div>
    <div className="filter-bar">
      <label>Buscar<input type="search" value={query} onChange={e => filter(setQuery, e.target.value)} placeholder="Concepto o cuenta" /></label>
      <label>Cuenta<select value={account} onChange={e => filter(setAccount, e.target.value)}><option value="">Todas</option>{p.cashAccounts.filter(a => !a.voided).map(a => <option key={a.id} value={a.id}>{a.value.name}</option>)}</select></label>
      <label>Tipo<select value={kind} onChange={e => filter(setKind, e.target.value)}><option value="">Todos</option>{(['income', 'expense', 'transfer', 'cardPayment'] as const).map(k => <option key={k} value={k}>{types[k][0]}</option>)}</select></label>
      <label>Estado<select value={status} onChange={e => filter(setStatus, e.target.value)}><option value="">Todos</option><option value="active">Registrados</option><option value="voided">Anulados</option></select></label>
      <label>Desde<input type="date" value={from} onChange={e => filter(setFrom, e.target.value)} /></label>
      <label>Hasta<input type="date" value={to} min={from} onChange={e => filter(setTo, e.target.value)} /></label>
      <button className="text-button" onClick={() => { setAccount(''); setQuery(''); setKind(''); setStatus(''); range('', ''); }}>Limpiar filtros</button>
    </div>
    <p className="caption">Entradas {money(incoming)} · Salidas {money(outgoing)} · Flujo neto {signedMoney(incoming - outgoing)} · Transferencias {money(transfers)}</p>
    <div className="inline-actions"><button className="secondary" disabled={!rows.length} onClick={() => exportRows(rows, 'paymentplan-cuentas-resultados')}>Exportar resultados</button><button className="secondary" disabled={!full.length} onClick={() => exportRows(full, 'paymentplan-cuentas-historial')}>Exportar historial completo</button></div>
    {!rows.length ? <p>{full.length ? 'No hay movimientos que coincidan con los filtros.' : 'Aún no hay movimientos en tus cuentas.'}</p> : <div className="table-wrap"><table className="history-table"><thead><tr><th>Concepto / cuenta</th><th>Fecha</th><th>Tipo</th><th className="numeric">Importe</th><th>Acciones</th></tr></thead><tbody>
      {rows.slice((at - 1) * historyPageSize, at * historyPageSize).map(({ id, value: v, voided }) => <tr key={id} className={voided ? 'voided' : ''}>
        <td className="history-concept"><button className="text-button" onClick={() => setDetail(id)}>{v.description || types[v.kind][0]}</button><small>{accountName(v.accountId)}{v.toAccountId && ' → ' + accountName(v.toAccountId)}</small></td>
        <td>{shortDate(v.date)}</td><td><MovementType kind={v.kind} />{voided && <small>Anulado</small>}</td>
        <td className="numeric history-amount">{v.kind === 'transfer' && !account ? money(v.amountCents) : signedMoney(sign(v) * v.amountCents)}</td>
        <td><MovementActions>{voided ? <button disabled={disabled} className="secondary" onClick={() => restore(id)}>Restaurar</button> : <>
          {v.kind !== 'cardPayment' && <button disabled={disabled} className="secondary" onClick={() => edit(id)}>Editar</button>}
          <button disabled={disabled} className="text-button" onClick={() => remove(id)}>Anular</button></>}</MovementActions></td>
      </tr>)}
    </tbody></table></div>}
    <HistoryPagination count={rows.length} page={at} change={setPage} />
    {selected && <Dialog title={selected.value.description || types[selected.value.kind][0]} close={() => setDetail('')}><p>{shortDate(selected.value.date)} · {money(selected.value.amountCents)} · {selected.voided ? 'Anulado' : 'Registrado'}</p><p>{accountName(selected.value.accountId)}{selected.value.toAccountId && ' → ' + accountName(selected.value.toAccountId)}</p><MovementType kind={selected.value.kind} />{selected.value.cardMovementId && <p><a className="secondary" href={`#/movimientos?registro=${selected.value.cardMovementId}`}>Ver pago en tarjeta</a></p>}</Dialog>}
  </section>;
}
