import { useEffect, useRef, useState } from 'react';
import type { Locale, WorkshopEntity, WorkshopEvent, WorkshopSnapshot } from '@dakzo/core';
import { formatUsd } from '@dakzo/core';
import { AccountApiError } from './account-client';
import { WorkshopApi } from './workshop-client';
import { workshopErrorKey } from './workshop-i18n';
import type { WorkshopTextKey } from './workshop-i18n';
import { activityLabel, dateLabel, EmptyState, entityLabel, recordLabel, useWorkshopText } from './workshop-ui';

export default function WorkshopHistory({ api, data, locale, scope }: { api: WorkshopApi; data: WorkshopSnapshot; locale: Locale; scope?: { entity: WorkshopEntity; id: string } }) {
  const t = useWorkshopText(locale);
  const [events, setEvents] = useState<WorkshopEvent[]>(scope ? [] : data.history.events);
  const [cursor, setCursor] = useState<string | null>(scope ? null : data.history.nextCursor);
  const [busy, setBusy] = useState(!!scope);
  const [error, setError] = useState<WorkshopTextKey | null>(null);
  const [refresh, setRefresh] = useState(0);
  const historyGeneration = useRef(0); const pagination = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController(); historyGeneration.current++; pagination.current?.abort(); pagination.current = null; setError(null);
    const cleanup = () => { abort.abort(); pagination.current?.abort(); pagination.current = null; historyGeneration.current++; };
    if (!scope) { setEvents(data.history.events); setCursor(data.history.nextCursor); setBusy(false); return cleanup; }
    setBusy(true); setEvents([]); setCursor(null);
    void api.history(data.garageId, data.finance !== null, { entityType: scope.entity, entityId: scope.id }, abort.signal).then(page => {
      if (!abort.signal.aborted) { setEvents(page.events); setCursor(page.nextCursor); }
    }).catch(reason => { if (!abort.signal.aborted) setError(workshopErrorKey(reason instanceof AccountApiError ? reason.code : 'request_failed')); }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return cleanup;
  }, [api, data.garageId, data.history, data.finance !== null, scope?.entity, scope?.id, refresh]);
  const more = async () => {
    if (busy || pagination.current || !cursor) return;
    const controller = new AbortController(); const generation = historyGeneration.current; pagination.current = controller; setBusy(true); setError(null);
    try {
      const page = await api.history(data.garageId, data.finance !== null, { cursor, ...(scope ? { entityType: scope.entity, entityId: scope.id } : {}) }, controller.signal);
      if (controller.signal.aborted || generation !== historyGeneration.current) return;
      setEvents(current => [...current, ...page.events.filter(item => !current.some(existing => existing.id === item.id))]); setCursor(page.nextCursor);
    } catch (reason) { if (!controller.signal.aborted && generation === historyGeneration.current) setError(workshopErrorKey(reason instanceof AccountApiError ? reason.code : 'request_failed')); }
    finally { if (pagination.current === controller) { pagination.current = null; setBusy(false); } }
  };
  const labels: Record<string, WorkshopTextKey> = {
    display_name: 'customerName', email: 'email', phone: 'phone', notes: 'notes',
    customer_id: 'customer', make: 'make', model: 'model', model_year: 'modelYear', vin: 'vin', registration_number: 'registrationNumber',
    vehicle_id: 'vehicle', assigned_user_id: 'assignee', complaint: 'complaint', status: 'status',
    job_id: 'job', starts_at: 'startsAt', ends_at: 'endsAt', service: 'service',
    sku: 'sku', name: 'partName', unit_price_cents: 'unitPrice', minimum_quantity: 'minimumQuantity',
  };
  const statuses = ['inspection', 'working', 'ready', 'closed', 'cancelled', 'booked', 'checked_in', 'draft', 'sent', 'accepted', 'declined', 'issued', 'void'];
  const asObject = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const safeNumber = (value: unknown) => (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const formatValue = (field: string, value: unknown): string => {
    if (value === null || value === undefined || value === '') return t('noValue');
    if (typeof value === 'string') {
      if (field === 'customer_id') return recordLabel(data, 'customers', value) || t('noValue');
      if (field === 'vehicle_id') return recordLabel(data, 'vehicles', value) || t('noValue');
      if (field === 'job_id') return recordLabel(data, 'jobs', value) || t('noValue');
      if (field === 'assigned_user_id') return data.assignees.find(person => person.userId === value)?.displayName ?? t('formerMember');
      if (field === 'status' && statuses.includes(value)) return t(value as WorkshopTextKey);
      if ((field === 'starts_at' || field === 'ends_at') && Number.isFinite(Date.parse(value))) return dateLabel(value, locale);
    }
    const number = safeNumber(value);
    if (field === 'unit_price_cents' && number !== null && number >= 0) return formatUsd(number, locale);
    if ((field === 'minimum_quantity' || field === 'model_year') && number !== null) return new Intl.NumberFormat(locale, { useGrouping: field !== 'model_year' }).format(number);
    return typeof value === 'string' || typeof value === 'number' ? String(value) : t('noValue');
  };
  const changes = (event: WorkshopEvent) => {
    const before = asObject(event.details.before); const after = asObject(event.details.after);
    const fields = Object.keys(labels).filter(field => (Object.hasOwn(before, field) || Object.hasOwn(after, field)) && (field !== 'unit_price_cents' || data.finance));
    const rows = fields.map(field => ({ key: field, label: t(labels[field]!), before: formatValue(field, before[field]), after: formatValue(field, after[field]) })).filter(row => row.before !== row.after);
    const beforeTotal = safeNumber(event.details.beforeTotalCents); const total = safeNumber(event.details.totalCents);
    if (data.finance && beforeTotal !== null && total !== null && beforeTotal >= 0 && total >= 0 && beforeTotal !== total) rows.push({ key: 'total', label: t('total'), before: formatUsd(beforeTotal, locale), after: formatUsd(total, locale) });
    if (typeof event.details.beforeStatus === 'string' && typeof event.details.status === 'string' && statuses.includes(event.details.beforeStatus) && statuses.includes(event.details.status)) rows.push({ key: 'documentStatus', label: t('status'), before: t(event.details.beforeStatus as WorkshopTextKey), after: t(event.details.status as WorkshopTextKey) });
    const linesText = (value: unknown) => Array.isArray(value) ? value.slice(0, 50).map(entry => {
      const item = asObject(entry); const quantity = safeNumber(item.quantity); const price = safeNumber(item.unitPriceCents ?? item.unit_price_cents);
      return typeof item.description === 'string' && quantity !== null && price !== null && price >= 0 ? `${item.description} · ${new Intl.NumberFormat(locale).format(quantity)} × ${formatUsd(price, locale)}` : '';
    }).filter(Boolean).join('\n') : '';
    if (data.finance && Array.isArray(event.details.previousLines) && Array.isArray(event.details.lines)) {
      const previous = linesText(event.details.previousLines); const next = linesText(event.details.lines);
      if (previous !== next) rows.push({ key: 'lines', label: t('lines'), before: previous, after: next });
    }
    if (!rows.length) return null;
    return <details className="workshop-change-details"><summary>{t('changedFields')}</summary><dl>{rows.map(row => <div key={row.key}><dt>{row.label}</dt><dd><span className="sr-only">{t('before')}: </span><del dir="auto">{row.before}</del><ins dir="auto"><span className="sr-only">{t('after')}: </span>{row.after}</ins></dd></div>)}</dl></details>;
  };
  const detail = (event: WorkshopEvent) => {
    const reason = event.details.reason;
    const status = event.details.status;
    const amount = event.details.amountCents;
    const delta = event.details.delta;
    return <div className="workshop-history-details">
      {typeof reason === 'string' && <p dir="auto">{reason}</p>}
      {typeof status === 'string' && ['inspection', 'working', 'ready', 'closed', 'cancelled', 'booked', 'checked_in', 'draft', 'sent', 'accepted', 'declined', 'issued', 'void'].includes(status) && <span>{t('status')}: {t(status as WorkshopTextKey)}</span>}
      {data.finance && typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0 && <span>{formatUsd(amount, locale)}</span>}
      {typeof delta === 'number' && Number.isSafeInteger(delta) && <span>{t('quantity')}: {delta > 0 ? '+' : ''}{new Intl.NumberFormat(locale).format(delta)}</span>}
    </div>;
  };
  return <div className="workshop-history">
    {error && <div className="workshop-notice is-error" role="alert"><p>{t(error)}</p><button type="button" className="button secondary small" onClick={() => setRefresh(value => value + 1)} disabled={busy}>{t('retry')}</button></div>}
    {!events.length && !busy && !error && <EmptyState title={t('noRecords')}/>}
    <ol className="workshop-timeline">{events.map(event => <li key={event.id}><span className="workshop-timeline-dot" aria-hidden="true"/><div className="workshop-history-entry"><div className="workshop-history-heading"><strong>{t(entityLabel[event.entityType])} · {activityLabel(event, t)}</strong><time dateTime={event.createdAt}>{dateLabel(event.createdAt, locale)}</time></div><p dir="auto">{recordLabel(data, event.entityType, event.entityId)}</p><small>{t('by')}: <span dir="auto">{event.actorName ?? t('system')}</span></small>{detail(event)}{changes(event)}</div></li>)}</ol>
    {busy && <p className="workshop-loading" role="status">{t('loadingRecords')}</p>}
    {cursor && <button type="button" className="button secondary" disabled={busy} onClick={() => void more()}>{t('olderHistory')}</button>}
  </div>;
}
