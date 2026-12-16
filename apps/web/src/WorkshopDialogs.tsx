import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Locale, WorkshopDocumentLine, WorkshopLineInput, WorkshopSnapshot } from '@dakzo/core';
import { formatUsd } from '@dakzo/core';
import { parseWorkshopMoney, WorkshopApi } from './workshop-client';
import { workshopErrorKey } from './workshop-i18n';
import type { WorkshopTextKey } from './workshop-i18n';
import { currentRecord, dateLabel, recordLabel, StatusBadge, useWorkshopText, WorkshopModal } from './workshop-ui';
import type { EditorEntity, WorkshopCommand, WorkshopDialogState, WorkshopText } from './workshop-ui';
import WorkshopHistory from './WorkshopHistory';

type Props = {
  api: WorkshopApi; data: WorkshopSnapshot; locale: Locale; garageName: string; dialog: WorkshopDialogState;
  busy: boolean; pending: boolean; errorCode: string | null; onRetry: () => void; onClose: () => void;
  onOpen: (dialog: WorkshopDialogState) => void; onCommand: (command: WorkshopCommand) => Promise<boolean>;
};
type LineDraft = { key: string; partId: string; description: string; quantity: string; price: string };
type EditorState = Extract<WorkshopDialogState, { kind: 'editor' }>;
const titles: Record<EditorEntity, [WorkshopTextKey, WorkshopTextKey]> = { customers: ['newCustomer', 'editCustomer'], vehicles: ['newVehicle', 'editVehicle'], jobs: ['newJob', 'editJob'], appointments: ['newAppointment', 'editAppointment'], parts: ['newPart', 'editPart'], estimates: ['newEstimate', 'editEstimate'], invoices: ['newInvoice', 'editInvoice'] };
const moneyInput = (value: number) => String(BigInt(value) / 100n) + '.' + String(BigInt(value) % 100n).padStart(2, '0');
const localInput = (iso: string) => { const date = new Date(iso); return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const wholeNumber = (value: string, minimum = 0) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= minimum ? Number(value) : null;
const blankLine = (): LineDraft => ({ key: crypto.randomUUID(), partId: '', description: '', quantity: '1', price: '0.00' });
const lineDraft = (value: WorkshopDocumentLine): LineDraft => ({ key: value.id, partId: value.partId ?? '', description: value.description, quantity: String(value.quantity), price: moneyInput(value.unitPriceCents) });

function initialEditor(data: WorkshopSnapshot, editor: EditorState): { fields: Record<string, string>; lines: LineDraft[]; version?: number } {
  const base = currentRecord(data, editor.entity, editor.id); let fields: Record<string, string> = {}; let lines: LineDraft[] = [];
  if (editor.entity === 'customers') {
    const row = data.customers.find(item => item.id === editor.id); fields = { displayName: row?.displayName ?? '', email: row?.email ?? '', phone: row?.phone ?? '', notes: row?.notes ?? '' };
  } else if (editor.entity === 'vehicles') {
    const row = data.vehicles.find(item => item.id === editor.id); fields = { customerId: row?.customerId ?? editor.parentId ?? '', make: row?.make ?? '', model: row?.model ?? '', modelYear: String(row?.modelYear ?? new Date().getFullYear()), vin: row?.vin ?? '', registrationNumber: row?.registrationNumber ?? '', notes: row?.notes ?? '' };
  } else if (editor.entity === 'jobs') {
    const row = data.jobs.find(item => item.id === editor.id); fields = { vehicleId: row?.vehicleId ?? editor.parentId ?? '', assignedUserId: row?.assignedUserId ?? '', complaint: row?.complaint ?? '', notes: row?.notes ?? '', status: row?.status ?? 'inspection' };
  } else if (editor.entity === 'appointments') {
    const row = data.appointments.find(item => item.id === editor.id); const start = new Date(Date.now() + 60 * 60_000); start.setMinutes(0, 0, 0);
    fields = { vehicleId: row?.vehicleId ?? editor.parentId ?? '', jobId: row?.jobId ?? '', service: row?.service ?? '', startsAt: localInput(row?.startsAt ?? start.toISOString()), endsAt: localInput(row?.endsAt ?? new Date(start.getTime() + 60 * 60_000).toISOString()) };
  } else if (editor.entity === 'parts') {
    const row = data.parts.find(item => item.id === editor.id); fields = { sku: row?.sku ?? '', name: row?.name ?? '', unitPrice: moneyInput(row?.unitPriceCents ?? 0), minimumQuantity: String(row?.minimumQuantity ?? 0) };
  } else {
    const row = data.finance?.[editor.entity].find(item => item.id === editor.id); fields = { jobId: row?.jobId ?? editor.parentId ?? '' }; lines = row?.lines.map(lineDraft) ?? [blankLine()];
  }
  return { fields, lines, version: base?.version };
}

function ActionFeedback({ pending, errorCode, busy, onRetry, t }: Pick<Props, 'pending' | 'errorCode' | 'busy' | 'onRetry'> & { t: WorkshopText }) {
  if (pending) return <div className="workshop-notice is-warning" role="alert"><p>{t('errorRetry')}</p><button type="button" className="button primary" disabled={busy} onClick={onRetry}>{busy ? t('processing') : t('retrySaved')}</button></div>;
  return errorCode ? <div className="form-error" role="alert">{t(workshopErrorKey(errorCode))}</div> : null;
}
function FormActions({ t, busy, pending, onClose, creating, disabled = false }: { t: WorkshopText; busy: boolean; pending: boolean; onClose: () => void; creating?: boolean; disabled?: boolean }) {
  return <div className="modal-actions"><button className="button secondary" type="button" disabled={busy || pending} onClick={onClose}>{t('cancel')}</button><button className="button primary" type="submit" disabled={busy || pending || disabled}>{t(busy ? 'processing' : creating ? 'create' : 'save')}</button></div>;
}
function LatestValues({ data, editor, locale }: { data: WorkshopSnapshot; editor: EditorState; locale: Locale }) {
  const t = useWorkshopText(locale); const latest = initialEditor(data, editor);
  const names: Record<string, WorkshopTextKey> = { displayName: 'customerName', email: 'email', phone: 'phone', notes: 'notes', customerId: 'customer', make: 'make', model: 'model', modelYear: 'modelYear', vin: 'vin', registrationNumber: 'registrationNumber', vehicleId: 'vehicle', assignedUserId: 'assignee', complaint: 'complaint', status: 'status', jobId: 'job', service: 'service', startsAt: 'startsAt', endsAt: 'endsAt', sku: 'sku', name: 'partName', unitPrice: 'unitPrice', minimumQuantity: 'minimumQuantity' };
  const display = (key: string, value: string) => {
    if (key === 'customerId') return recordLabel(data, 'customers', value);
    if (key === 'vehicleId') return recordLabel(data, 'vehicles', value);
    if (key === 'jobId') return recordLabel(data, 'jobs', value);
    if (key === 'assignedUserId') return data.assignees.find(item => item.userId === value)?.displayName ?? t('unassigned');
    if (key === 'status') return t(value as WorkshopTextKey);
    return value || '—';
  };
  return <details className="workshop-conflict-values" open><summary>{t('latestSaved')}</summary><dl>{Object.entries(latest.fields).map(([key, value]) => <div key={key}><dt>{t(names[key] ?? 'description')}</dt><dd dir="auto">{display(key, value)}</dd></div>)}</dl>{latest.lines.map(line => <p key={line.key} dir="auto">{line.description} · {line.quantity} × {line.price} USD</p>)}</details>;
}
function EditorDialog(props: Props & { dialog: EditorState }) {
  const { data, locale, dialog, busy, pending, errorCode, onCommand, onClose, onRetry } = props; const t = useWorkshopText(locale);
  const [initial] = useState(() => initialEditor(data, dialog)); const [fields, setFields] = useState(initial.fields); const [lines, setLines] = useState(initial.lines); const [version, setVersion] = useState(initial.version); const [localError, setLocalError] = useState<WorkshopTextKey | null>(null);
  const latest = currentRecord(data, dialog.entity, dialog.id); const conflict = errorCode === 'version_conflict' && latest !== undefined && latest.version !== version;
  const field = (name: string, value: string) => { setFields(current => ({ ...current, [name]: value, ...(name === 'vehicleId' && dialog.entity === 'appointments' ? { jobId: '' } : {}) })); setLocalError(null); };
  const input = (name: string, key: WorkshopTextKey, options: { type?: string; required?: boolean; maxLength?: number; inputMode?: 'decimal' | 'numeric'; readOnly?: boolean; min?: number; max?: number } = {}) => <label><span>{t(key)}</span><input name={name} value={fields[name] ?? ''} onChange={event => field(name, event.currentTarget.value)} aria-label={t(key)} type={options.type ?? 'text'} required={options.required ?? false} maxLength={options.maxLength ?? 160} inputMode={options.inputMode} readOnly={options.readOnly} min={options.min} max={options.max} step={options.type === 'number' ? '1' : undefined} dir={['vin', 'phone', 'email', 'modelYear', 'unitPrice', 'minimumQuantity'].includes(name) ? 'ltr' : 'auto'}/></label>;
  const textarea = (name: string, key: WorkshopTextKey, maximum = 4000) => <label className="workshop-field-wide"><span>{t(key)}</span><textarea name={name} value={fields[name] ?? ''} onChange={event => field(name, event.currentTarget.value)} aria-label={t(key)} maxLength={maximum} rows={3} dir="auto"/></label>;
  const select = (name: string, key: WorkshopTextKey, values: { id: string; label: string }[], optional = false, disabled = false) => <label><span>{t(key)}</span><select name={name} aria-label={t(key)} value={fields[name] ?? ''} onChange={event => field(name, event.currentTarget.value)} required={!optional} disabled={disabled}><option value="">{t(optional ? 'none' : 'choose')}</option>{values.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>;
  const vehicleOptions = data.vehicles.filter(item => !item.archivedAt || item.id === fields.vehicleId).map(item => ({ id: item.id, label: recordLabel(data, 'vehicles', item.id) }));
  const jobOptions = data.jobs.filter(item => (item.status !== 'closed' && item.status !== 'cancelled') || item.id === fields.jobId).map(item => ({ id: item.id, label: item.reference + ' · ' + recordLabel(data, 'vehicles', item.vehicleId) }));
  const submit = async (event?: FormEvent<HTMLFormElement>, useVersion = version) => {
    event?.preventDefault(); if (busy || pending) return; setLocalError(null);
    let body: Record<string, unknown> = {};
    if (dialog.entity === 'customers') body = { displayName: fields.displayName.trim(), email: fields.email.trim() || null, phone: fields.phone.trim() || null, notes: fields.notes };
    else if (dialog.entity === 'vehicles') {
      const year = wholeNumber(fields.modelYear, 1886); if (year === null || year > 2100) { setLocalError('errorInput'); return; }
      body = { customerId: fields.customerId, make: fields.make.trim(), model: fields.model.trim(), modelYear: year, vin: fields.vin.trim().toUpperCase() || null, registrationNumber: fields.registrationNumber.trim() || null, notes: fields.notes };
    } else if (dialog.entity === 'jobs') {
      body = { assignedUserId: fields.assignedUserId || null, complaint: fields.complaint, notes: fields.notes, ...(!dialog.id || data.role === 'owner' || data.role === 'manager' ? { vehicleId: fields.vehicleId } : {}), ...(dialog.id ? { status: fields.status } : {}) };
    } else if (dialog.entity === 'appointments') {
      const starts = new Date(fields.startsAt); const ends = new Date(fields.endsAt);
      if (!Number.isFinite(starts.getTime()) || !Number.isFinite(ends.getTime()) || ends <= starts) { setLocalError('errorDate'); return; }
      body = { vehicleId: fields.vehicleId, jobId: fields.jobId || null, startsAt: starts.toISOString(), endsAt: ends.toISOString(), service: fields.service };
    } else if (dialog.entity === 'parts') {
      const price = parseWorkshopMoney(fields.unitPrice); const minimum = wholeNumber(fields.minimumQuantity);
      if (price === null) { setLocalError('errorMoney'); return; } if (minimum === null) { setLocalError('errorQuantity'); return; }
      body = { sku: fields.sku.trim(), name: fields.name.trim(), unitPriceCents: price, minimumQuantity: minimum };
    } else {
      const inputs: WorkshopLineInput[] = [];
      for (const line of lines) {
        const quantity = wholeNumber(line.quantity, 1); const price = parseWorkshopMoney(line.price);
        if (!line.description.trim() || quantity === null || price === null || !Number.isSafeInteger(quantity * price)) { setLocalError('errorLines'); return; }
        inputs.push({ partId: line.partId || null, description: line.description.trim(), quantity, unitPriceCents: price });
      }
      if (!inputs.length || inputs.length > 50 || !Number.isSafeInteger(inputs.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0))) { setLocalError('errorLines'); return; }
      body = { lines: inputs, ...(!dialog.id ? { jobId: fields.jobId } : {}) };
    }
    if (dialog.id) body.version = useVersion;
    await onCommand({ path: '/' + dialog.entity + (dialog.id ? '/' + dialog.id : ''), method: dialog.id ? 'PATCH' : 'POST', body });
  };
  const controls = () => {
    if (dialog.entity === 'customers') return <>{input('displayName', 'customerName', { required: true })}{input('email', 'email', { type: 'email', maxLength: 254 })}{input('phone', 'phone', { maxLength: 80 })}{textarea('notes', 'notes')}</>;
    if (dialog.entity === 'vehicles') return <>{select('customerId', 'customer', data.customers.filter(item => !item.archivedAt || item.id === fields.customerId).map(item => ({ id: item.id, label: item.displayName })))}{input('make', 'make', { required: true, maxLength: 80 })}{input('model', 'model', { required: true, maxLength: 120 })}{input('modelYear', 'modelYear', { required: true, type: 'number', min: 1886, max: 2100 })}{input('vin', 'vin', { maxLength: 17 })}{input('registrationNumber', 'registrationNumber', { maxLength: 80 })}{textarea('notes', 'notes')}</>;
    if (dialog.entity === 'jobs') return <>{select('vehicleId', 'vehicle', vehicleOptions, false, !!dialog.id && data.role === 'technician')}{select('assignedUserId', 'assignee', data.assignees.filter(person => person.role !== 'viewer' || person.userId === fields.assignedUserId).map(person => ({ id: person.userId, label: person.displayName })), true)}{dialog.id && select('status', 'status', (['inspection', 'working', 'ready'] as const).map(status => ({ id: status, label: t(status) })))}{textarea('complaint', 'complaint')}{textarea('notes', 'notes')}</>;
    if (dialog.entity === 'appointments') return <>{select('vehicleId', 'vehicle', vehicleOptions)}{select('jobId', 'linkedJob', data.jobs.filter(item => item.vehicleId === fields.vehicleId && ((item.status !== 'closed' && item.status !== 'cancelled') || item.id === fields.jobId)).map(item => ({ id: item.id, label: item.reference })), true)}{input('startsAt', 'startsAt', { type: 'datetime-local', required: true })}{input('endsAt', 'endsAt', { type: 'datetime-local', required: true })}<p className="workshop-form-caption workshop-field-wide">{t('localTime')}</p>{textarea('service', 'service', 1000)}</>;
    if (dialog.entity === 'parts') return <>{input('sku', 'sku', { required: true, maxLength: 100 })}{input('name', 'partName', { required: true })}{input('unitPrice', 'unitPrice', { required: true, inputMode: 'decimal', maxLength: 20 })}{input('minimumQuantity', 'minimumQuantity', { required: true, type: 'number', min: 0 })}</>;
    return <>{select('jobId', 'job', jobOptions, false, !!dialog.id)}<p className="workshop-form-caption workshop-field-wide">{t('billingStockHint')}</p><div className="workshop-field-wide workshop-line-editor"><h3>{t('lines')}</h3>{lines.map((line, index) => <div className="workshop-line" key={line.key}><div className="workshop-line-heading"><strong>{index + 1}</strong><button className="text-button" type="button" disabled={lines.length <= 1} onClick={() => setLines(current => current.filter(item => item.key !== line.key))}>{t('removeLine')}</button></div><label><span>{t('part')}</span><select aria-label={t('part') + ' ' + (index + 1)} value={line.partId} onChange={event => { const selected = data.parts.find(item => item.id === event.currentTarget.value); setLines(current => current.map(item => item.key === line.key ? { ...item, partId: selected?.id ?? '', ...(selected ? { description: selected.name, price: moneyInput(selected.unitPriceCents) } : {}) } : item)); }}><option value="">{t('serviceLine')}</option>{data.parts.filter(part => !part.archivedAt || part.id === line.partId).map(part => <option key={part.id} value={part.id}>{part.sku + ' · ' + part.name}</option>)}</select></label><label><span>{t('description')}</span><input aria-label={t('description') + ' ' + (index + 1)} value={line.description} required maxLength={500} dir="auto" onChange={event => { const value = event.currentTarget.value; setLines(current => current.map(item => item.key === line.key ? { ...item, description: value } : item)); }}/></label><div className="workshop-form-grid"><label><span>{t('quantity')}</span><input aria-label={t('quantity') + ' ' + (index + 1)} type="number" min="1" step="1" value={line.quantity} required onChange={event => { const value = event.currentTarget.value; setLines(current => current.map(item => item.key === line.key ? { ...item, quantity: value } : item)); }}/></label><label><span>{t('unitPrice')}</span><input aria-label={t('unitPrice') + ' ' + (index + 1)} inputMode="decimal" value={line.price} required maxLength={20} onChange={event => { const value = event.currentTarget.value; setLines(current => current.map(item => item.key === line.key ? { ...item, price: value } : item)); }}/></label></div></div>)}<button className="button secondary small" type="button" disabled={lines.length >= 50} onClick={() => setLines(current => [...current, blankLine()])}>{t('addLine')}</button></div></>;
  };
  return <WorkshopModal title={t(titles[dialog.entity][dialog.id ? 1 : 0])} onClose={onClose} disabled={busy || pending} t={t} wide={dialog.entity === 'estimates' || dialog.entity === 'invoices'}><form className="workshop-form" onSubmit={event => void submit(event)}><fieldset disabled={busy || pending}><div className="workshop-form-grid">{controls()}</div></fieldset>{localError && <div className="form-error" role="alert">{t(localError)}</div>}<ActionFeedback pending={pending} errorCode={errorCode === 'version_conflict' && !conflict ? null : errorCode} busy={busy} onRetry={onRetry} t={t}/>{conflict && <div className="workshop-conflict"><LatestValues data={data} editor={dialog} locale={locale}/><div className="workshop-row-actions"><button type="button" className="button secondary small" disabled={busy || pending} onClick={() => { const saved = initialEditor(data, dialog); setFields(saved.fields); setLines(saved.lines); setVersion(saved.version); }}>{t('useLatest')}</button><button type="button" className="button primary small" disabled={busy || pending} onClick={() => { setVersion(latest.version); void submit(undefined, latest.version); }}>{t('applyMyChanges')}</button></div></div>}<FormActions t={t} busy={busy} pending={pending} onClose={onClose} creating={!dialog.id} disabled={conflict}/></form></WorkshopModal>;
}

function MovementDialog(props: Props & { dialog: Extract<WorkshopDialogState, { kind: 'movement' }> }) {
  const { data, locale, dialog, busy, pending, errorCode, onCommand, onClose, onRetry } = props; const t = useWorkshopText(locale);
  const [partId, setPartId] = useState(dialog.partId); const [jobId, setJobId] = useState(dialog.jobId ?? ''); const [quantity, setQuantity] = useState('1'); const [reason, setReason] = useState(''); const [error, setError] = useState<WorkshopTextKey | null>(null);
  const selected = data.parts.find(item => item.id === partId);
  return <WorkshopModal title={t(dialog.direction === 'receive' ? 'receiveStock' : 'issueStock')} onClose={onClose} disabled={busy || pending} t={t}><form className="workshop-form" onSubmit={event => { event.preventDefault(); const number = wholeNumber(quantity, 1); if (number === null) { setError('errorQuantity'); return; } setError(null); void onCommand({ path: '/stock-movements', method: 'POST', body: { partId, jobId: dialog.direction === 'issue' ? jobId : null, delta: dialog.direction === 'issue' ? -number : number, reason: reason.trim() } }); }}><fieldset disabled={busy || pending}><label><span>{t('part')}</span><select aria-label={t('part')} value={partId} required onChange={event => setPartId(event.currentTarget.value)}>{data.parts.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.sku + ' · ' + item.name}</option>)}</select></label><p className="workshop-form-caption">{t('available')}: {selected?.quantity ?? 0}</p>{dialog.direction === 'issue' && <label><span>{t('job')}</span><select aria-label={t('job')} value={jobId} required onChange={event => setJobId(event.currentTarget.value)}><option value="">{t('choose')}</option>{data.jobs.filter(item => item.status !== 'closed' && item.status !== 'cancelled').map(item => <option key={item.id} value={item.id}>{item.reference + ' · ' + recordLabel(data, 'vehicles', item.vehicleId)}</option>)}</select></label>}<label><span>{t('quantity')}</span><input name="quantity" aria-label={t('quantity')} type="number" min="1" step="1" required value={quantity} onChange={event => setQuantity(event.currentTarget.value)}/></label><label><span>{t(dialog.direction === 'receive' ? 'receiveReason' : 'issueReason')}</span><textarea name="reason" aria-label={t('reason')} required rows={3} maxLength={160} value={reason} dir="auto" onChange={event => setReason(event.currentTarget.value)}/></label></fieldset>{error && <div className="form-error" role="alert">{t(error)}</div>}<ActionFeedback pending={pending} errorCode={errorCode} busy={busy} onRetry={onRetry} t={t}/><FormActions t={t} busy={busy} pending={pending} onClose={onClose}/></form></WorkshopModal>;
}
function PaymentDialog(props: Props & { dialog: Extract<WorkshopDialogState, { kind: 'payment' }> }) {
  const { data, locale, dialog, busy, pending, errorCode, onCommand, onClose, onRetry } = props; const t = useWorkshopText(locale); const invoice = data.finance!.invoices.find(item => item.id === dialog.invoiceId)!;
  const [amount, setAmount] = useState(moneyInput(invoice.balanceCents)); const [method, setMethod] = useState('cash'); const [reference, setReference] = useState(''); const [error, setError] = useState<WorkshopTextKey | null>(null);
  return <WorkshopModal title={t('recordPayment')} onClose={onClose} disabled={busy || pending} t={t}><form className="workshop-form" onSubmit={event => { event.preventDefault(); const cents = parseWorkshopMoney(amount); if (cents === null || cents === 0) { setError('errorMoney'); return; } if (cents > invoice.balanceCents) { setError('errorOverpayment'); return; } setError(null); void onCommand({ path: '/invoices/' + invoice.id + '/payments', method: 'POST', body: { amountCents: cents, method, reference: reference.trim() } }); }}><div className="payment-summary"><span>{invoice.reference} · {t('balance')}</span><strong>{formatUsd(invoice.balanceCents, locale)}</strong></div><fieldset disabled={busy || pending}><label><span>{t('paymentAmount')}</span><input name="amount" aria-label={t('paymentAmount')} inputMode="decimal" value={amount} maxLength={20} required onChange={event => setAmount(event.currentTarget.value)}/></label><label><span>{t('paymentMethod')}</span><select name="method" aria-label={t('paymentMethod')} value={method} onChange={event => setMethod(event.currentTarget.value)}>{(['cash', 'card', 'bank', 'other'] as const).map(item => <option key={item} value={item}>{t(item)}</option>)}</select></label><label><span>{t('paymentReference')}</span><input name="reference" aria-label={t('paymentReference')} value={reference} maxLength={160} dir="auto" onChange={event => setReference(event.currentTarget.value)}/></label></fieldset>{error && <div className="form-error" role="alert">{t(error)}</div>}<ActionFeedback pending={pending} errorCode={errorCode} busy={busy} onRetry={onRetry} t={t}/><FormActions t={t} busy={busy} pending={pending} onClose={onClose}/></form></WorkshopModal>;
}
function ConfirmDialog(props: Props & { dialog: Extract<WorkshopDialogState, { kind: 'confirm' }> }) {
  const { data, locale, dialog, busy, pending, errorCode, onCommand, onClose, onRetry } = props; const t = useWorkshopText(locale); const [reason, setReason] = useState('');
  const [baseVersion, setBaseVersion] = useState(dialog.command.body.version);
  const pieces = dialog.command.path.split('/'); const entity = pieces[1]; const id = pieces[2];
  const editor: EditorState | null = ['customers', 'vehicles', 'jobs', 'appointments', 'parts', 'estimates', 'invoices'].includes(entity) ? { kind: 'editor', entity: entity as EditorEntity, id } : null;
  const latest = editor ? currentRecord(data, editor.entity, editor.id) : undefined; const conflict = errorCode === 'version_conflict' && latest !== undefined && latest.version !== baseVersion;
  const send = (version: unknown = baseVersion) => onCommand({ ...dialog.command, body: { ...dialog.command.body, ...(version !== undefined ? { version } : {}), ...(dialog.reason ? { reason: reason.trim() } : {}) } });
  return <WorkshopModal title={t(dialog.title)} onClose={onClose} disabled={busy || pending} t={t}><form className="workshop-form" onSubmit={event => { event.preventDefault(); void send(); }}>{dialog.label && <strong className="workshop-dialog-record" dir="auto">{dialog.label}</strong>}{dialog.hint && <p className="workshop-form-caption">{t(dialog.hint)}</p>}<fieldset disabled={busy || pending}>{dialog.reason && <label><span>{t('reason')}</span><textarea name="reason" aria-label={t('reason')} required maxLength={entity === 'stock-movements' ? 160 : 500} rows={3} value={reason} dir="auto" onChange={event => setReason(event.currentTarget.value)}/></label>}</fieldset><ActionFeedback pending={pending} errorCode={errorCode === 'version_conflict' && !conflict ? null : errorCode} busy={busy} onRetry={onRetry} t={t}/>{conflict && editor && <div className="workshop-conflict"><LatestValues data={data} editor={editor} locale={locale}/><button className="button primary small" type="button" disabled={busy || pending || (!!dialog.reason && !reason.trim())} onClick={() => { setBaseVersion(latest.version); void send(latest.version); }}>{t('applyMyChanges')}</button></div>}<FormActions t={t} busy={busy} pending={pending} onClose={onClose} disabled={conflict}/></form></WorkshopModal>;
}

function DocumentDialog(props: Props & { dialog: Extract<WorkshopDialogState, { kind: 'document' }> }) {
  const { data, locale, dialog, busy, pending, onClose, onOpen, garageName } = props; const t = useWorkshopText(locale); const money = (value: number) => formatUsd(value, locale);
  const isInvoice = dialog.entity === 'invoices';
  const invoice = isInvoice ? data.finance!.invoices.find(item => item.id === dialog.id)! : null;
  const estimate = !isInvoice ? data.finance!.estimates.find(item => item.id === dialog.id)! : null;
  const document = invoice ?? estimate!; const job = data.jobs.find(item => item.id === document.jobId)!;
  const vehicle = data.vehicles.find(item => item.id === job.vehicleId)!; const customer = data.customers.find(item => item.id === vehicle.customerId)!;
  const savedVehicle = invoice?.vehicleSnapshot ?? vehicle; const savedCustomer = invoice?.customerSnapshot ?? customer;
  const active = job.status !== 'closed' && job.status !== 'cancelled'; const canWrite = data.permissions.includes('invoices:write') && active;
  const payments = invoice ? data.finance!.payments.filter(item => item.invoiceId === invoice.id).sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt)) : [];
  const reversals = invoice ? data.finance!.paymentReversals.filter(item => item.invoiceId === invoice.id) : [];
  const confirm = (title: WorkshopTextKey, path: string, options: { hint?: WorkshopTextKey; reason?: boolean; body?: Record<string, unknown> } = {}) => onOpen({ kind: 'confirm', title, hint: options.hint, reason: options.reason, label: document.reference, command: { path, method: 'POST', body: options.body ?? { version: document.version } } });
  return <WorkshopModal title={document.reference} onClose={onClose} disabled={busy || pending} t={t} wide><div className="invoice-content workshop-document">
    <header className="invoice-brand"><div className="brand-lockup"><div className="brand-symbol">D</div><div><strong>DAKZO<span>AUTO</span></strong><small dir="auto">{garageName}</small></div></div><div><span className="eyebrow muted">{t(isInvoice ? 'invoice' : 'estimate')}</span><strong className="workshop-reference">{document.reference}</strong></div></header>
    <div className={'workshop-document-state ' + (document.status === 'void' ? 'is-void' : document.status === 'draft' ? 'is-draft' : '')}>{document.status === 'void' ? t('voidLabel') : document.status === 'draft' ? t('draftLabel') : t(document.status)}</div>
    <div className="invoice-metadata"><div><small>{t('customerDetails')}</small><strong dir="auto">{savedCustomer.displayName}</strong>{savedCustomer.email && <span dir="auto">{savedCustomer.email}</span>}{savedCustomer.phone && <span dir="auto">{savedCustomer.phone}</span>}</div><div><small>{t('vehicleDetails')}</small><strong dir="auto">{savedVehicle.make + ' ' + savedVehicle.model + ' · ' + savedVehicle.modelYear}</strong>{savedVehicle.registrationNumber && <span dir="auto">{savedVehicle.registrationNumber}</span>}{savedVehicle.vin && <span className="workshop-code" dir="ltr">{savedVehicle.vin}</span>}<span>{job.reference}</span></div></div>
    {invoice?.issuedAt && <p className="workshop-document-date">{t('issuedOn')}: {dateLabel(invoice.issuedAt, locale)}</p>}{invoice?.voidedAt && <p className="workshop-document-date">{t('voidedOn')}: {dateLabel(invoice.voidedAt, locale)}</p>}
    {document.voidReason && <div className="workshop-document-reason"><strong>{t('reason')}</strong><p dir="auto">{document.voidReason}</p></div>}
    <div className="table-wrap"><table><thead><tr><th scope="col">{t('description')}</th><th scope="col">{t('quantity')}</th><th scope="col">{t('unitPrice')}</th><th scope="col">{t('total')}</th></tr></thead><tbody>{document.lines.map(line => <tr key={line.id}><td dir="auto">{line.description}</td><td>{line.quantity}</td><td>{money(line.unitPriceCents)}</td><td>{money(line.quantity * line.unitPriceCents)}</td></tr>)}</tbody></table></div>
    <div className="invoice-totals"><div><span>{t('total')}</span><strong>{money(document.totalCents)}</strong></div>{invoice && <><div><span>{t('paid')}</span><strong>{money(invoice.paidCents)}</strong></div><div className="remaining"><span>{t('balance')}</span><strong>{money(invoice.balanceCents)}</strong></div></>}</div>
    {invoice && <section className="workshop-document-payments"><h3>{t('payments')}</h3>{payments.length ? payments.map(payment => <article key={payment.id}><div><strong>{money(payment.amountCents)}</strong><span>{t(payment.method)} · {dateLabel(payment.recordedAt, locale)}</span>{payment.reference && <p dir="auto">{payment.reference}</p>}{payment.reversalId && <span className="badge neutral">{t('reversed')}</span>}</div>{canWrite && !payment.reversalId && <button type="button" className="text-button no-print" disabled={busy || pending} onClick={() => confirm('reversePayment', '/payments/' + payment.id + '/reverse', { hint: 'reversePaymentHint', reason: true, body: {} })}>{t('reversePayment')}</button>}</article>) : <p>{t('noPayments')}</p>}{reversals.length > 0 && <div className="workshop-reversal-history"><h4>{t('paymentReversals')}</h4>{reversals.map(item => <article key={item.id}><div><strong>−{money(item.amountCents)}</strong><span>{dateLabel(item.recordedAt, locale)}</span><p dir="auto">{item.reason}</p></div></article>)}</div>}</section>}
    {!active && <p className="workshop-form-caption no-print">{t('reopenHint')}</p>}
    <p className="workshop-form-caption no-print">{t('billingStockHint')}</p>
    <div className="workshop-document-actions no-print">
      {isInvoice && <button type="button" className="button secondary" onClick={() => window.print()}>{t('print')}</button>}
      {canWrite && document.status === 'draft' && <button type="button" className="button secondary" disabled={busy || pending} onClick={() => onOpen({ kind: 'editor', entity: dialog.entity, id: document.id })}>{t('edit')}</button>}
      {invoice && canWrite && invoice.status === 'draft' && <button type="button" className="button primary" disabled={busy || pending} onClick={() => confirm('issueInvoice', '/invoices/' + invoice.id + '/issue', { hint: 'issueInvoiceHint' })}>{t('issueInvoice')}</button>}
      {invoice && canWrite && invoice.status === 'issued' && invoice.balanceCents > 0 && <button type="button" className="button primary" disabled={busy || pending} onClick={() => onOpen({ kind: 'payment', invoiceId: invoice.id })}>{t('recordPayment')}</button>}
      {invoice && canWrite && invoice.status !== 'void' && <button type="button" className="button secondary" disabled={busy || pending || invoice.paidCents > 0} onClick={() => confirm('voidInvoice', '/invoices/' + invoice.id + '/void', { hint: 'voidInvoiceHint', reason: true })}>{t('voidInvoice')}</button>}
      {estimate && canWrite && estimate.status === 'draft' && <button type="button" className="button primary" disabled={busy || pending} onClick={() => confirm('sendEstimate', '/estimates/' + estimate.id + '/status', { body: { version: estimate.version, status: 'sent' } })}>{t('sendEstimate')}</button>}
      {estimate && canWrite && estimate.status === 'sent' && <><button type="button" className="button primary" disabled={busy || pending} onClick={() => confirm('acceptEstimate', '/estimates/' + estimate.id + '/status', { body: { version: estimate.version, status: 'accepted' } })}>{t('acceptEstimate')}</button><button type="button" className="button secondary" disabled={busy || pending} onClick={() => confirm('declineEstimate', '/estimates/' + estimate.id + '/status', { body: { version: estimate.version, status: 'declined' } })}>{t('declineEstimate')}</button></>}
      {estimate && canWrite && estimate.status === 'accepted' && !estimate.convertedInvoiceId && <button type="button" className="button primary" disabled={busy || pending} onClick={() => confirm('convertEstimate', '/estimates/' + estimate.id + '/convert')}>{t('convertEstimate')}</button>}
      {estimate?.convertedInvoiceId && <button type="button" className="button secondary" disabled={busy || pending} onClick={() => onOpen({ kind: 'document', entity: 'invoices', id: estimate.convertedInvoiceId! })}>{t('invoice')}</button>}
      {estimate && canWrite && estimate.status !== 'void' && !estimate.convertedInvoiceId && <button type="button" className="button secondary" disabled={busy || pending} onClick={() => confirm('voidEstimate', '/estimates/' + estimate.id + '/status', { reason: true, body: { version: estimate.version, status: 'void' } })}>{t('voidEstimate')}</button>}
    </div>
  </div></WorkshopModal>;
}

export default function WorkshopDialogs(props: Props) {
  const { dialog, data, locale, busy, pending, onClose } = props; const t = useWorkshopText(locale);
  if (dialog.kind === 'editor') return <EditorDialog {...props} dialog={dialog}/>;
  if (dialog.kind === 'movement') return <MovementDialog {...props} dialog={dialog}/>;
  if (dialog.kind === 'payment') return <PaymentDialog {...props} dialog={dialog}/>;
  if (dialog.kind === 'confirm') return <ConfirmDialog {...props} dialog={dialog}/>;
  if (dialog.kind === 'history') return <WorkshopModal title={t('viewHistory') + ' · ' + recordLabel(data, dialog.entity, dialog.id)} onClose={onClose} disabled={busy || pending} t={t} wide><WorkshopHistory api={props.api} data={data} locale={locale} scope={{ entity: dialog.entity, id: dialog.id }}/></WorkshopModal>;
  return <DocumentDialog {...props} dialog={dialog}/>;
}
