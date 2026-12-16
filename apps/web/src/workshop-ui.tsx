import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Locale, WorkshopEntity, WorkshopEvent, WorkshopSnapshot } from '@dakzo/core';
import { formatUsd } from '@dakzo/core';
import { workshopText } from './workshop-i18n';
import type { WorkshopTextKey } from './workshop-i18n';

export type WorkshopSection = 'dashboard' | 'customers' | 'vehicles' | 'appointments' | 'jobs' | 'inventory' | 'estimates' | 'invoices' | 'history' | 'account' | 'diagnostics' | 'coding';
export type EditorEntity = 'customers' | 'vehicles' | 'jobs' | 'appointments' | 'parts' | 'estimates' | 'invoices';
export type WorkshopCommand = { path: string; method: 'POST' | 'PATCH'; body: Record<string, unknown> };
export type WorkshopDialogState =
  | { kind: 'editor'; entity: EditorEntity; id?: string; parentId?: string }
  | { kind: 'document'; entity: 'estimates' | 'invoices'; id: string }
  | { kind: 'movement'; partId: string; direction: 'receive' | 'issue'; jobId?: string }
  | { kind: 'payment'; invoiceId: string }
  | { kind: 'history'; entity: WorkshopEntity; id: string }
  | { kind: 'confirm'; title: WorkshopTextKey; hint?: WorkshopTextKey; label?: string; reason?: boolean; command: WorkshopCommand };
export type WorkshopText = (key: WorkshopTextKey, values?: Record<string, string | number>) => string;
export function useWorkshopText(locale: Locale): WorkshopText { return (key, values) => workshopText(locale, key, values); }
export const entityLabel: Record<WorkshopEntity, WorkshopTextKey> = { customers: 'customer', vehicles: 'vehicle', jobs: 'job', appointments: 'appointments', parts: 'part', 'stock-movements': 'stockHistory', estimates: 'estimate', invoices: 'invoice', payments: 'payments', 'payment-reversals': 'paymentReversals' };
export function recordLabel(data: WorkshopSnapshot, entity: WorkshopEntity, id: string): string {
  if (entity === 'customers') return data.customers.find(item => item.id === id)?.displayName ?? '';
  if (entity === 'vehicles') { const item = data.vehicles.find(row => row.id === id); return item ? item.make + ' ' + item.model + ' · ' + item.modelYear : ''; }
  if (entity === 'jobs') return data.jobs.find(item => item.id === id)?.reference ?? '';
  if (entity === 'parts') return data.parts.find(item => item.id === id)?.name ?? '';
  if (entity === 'estimates') return data.finance?.estimates.find(item => item.id === id)?.reference ?? '';
  if (entity === 'invoices') return data.finance?.invoices.find(item => item.id === id)?.reference ?? '';
  if (entity === 'appointments') { const row = data.appointments.find(item => item.id === id); return row ? recordLabel(data, 'vehicles', row.vehicleId) : ''; }
  if (entity === 'stock-movements') { const row = data.stockMovements.find(item => item.id === id); return row ? recordLabel(data, 'parts', row.partId) : ''; }
  if (entity === 'payments') { const row = data.finance?.payments.find(item => item.id === id); return row ? recordLabel(data, 'invoices', row.invoiceId) : ''; }
  if (entity === 'payment-reversals') { const row = data.finance?.paymentReversals.find(item => item.id === id); return row ? recordLabel(data, 'invoices', row.invoiceId) : ''; }
  return '';
}
export function currentRecord(data: WorkshopSnapshot, entity: EditorEntity, id?: string) {
  if (!id) return undefined;
  if (entity === 'estimates' || entity === 'invoices') return data.finance?.[entity].find(item => item.id === id);
  return data[entity].find(item => item.id === id);
}
export function dateLabel(value: string, locale: Locale, includeTime = true): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...(includeTime ? { timeStyle: 'short' as const } : {}) }).format(new Date(value));
}
export function moneyTotal(values: number[], locale: Locale): string {
  const cents = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (cents <= BigInt(Number.MAX_SAFE_INTEGER)) return formatUsd(Number(cents), locale);
  const fractions = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false }).format(Number(cents % 100n));
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(cents / 100n).map(part => part.type === 'fraction' ? fractions : part.value).join('');
}
export function StatusBadge({ status, t }: { status: WorkshopTextKey; t: WorkshopText }) {
  const tone = ['closed', 'issued', 'accepted', 'ready', 'checked_in'].includes(status) ? 'ready' : ['cancelled', 'void', 'declined', 'archived'].includes(status) ? 'neutral' : 'amber';
  return <span className={'badge ' + tone}>{t(status)}</span>;
}
export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return <div className="workshop-empty"><span className="workshop-empty-mark" aria-hidden="true">＋</span><h2>{title}</h2>{body && <p>{body}</p>}{action}</div>;
}
export function WorkshopModal({ title, onClose, disabled, t, children, wide = false }: { title: string; onClose: () => void; disabled: boolean; t: WorkshopText; children: ReactNode; wide?: boolean }) {
  const heading = useId(); const root = useRef<HTMLDivElement>(null); const latestClose = useRef(onClose); latestClose.current = onClose;
  const locked = useRef(disabled); locked.current = disabled;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null; const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    root.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked.current) latestClose.current();
      if (event.key === 'Tab') {
        const controls = Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []);
        if (!controls.length) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
        if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return <div className="modal-backdrop workshop-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !disabled) onClose(); }}><div ref={root} className={'modal workshop-modal' + (wide ? ' modal-wide' : '')} role="dialog" aria-modal="true" aria-labelledby={heading}>
    <header className="modal-header"><h2 id={heading}>{title}</h2><button type="button" className="icon-button" aria-label={t('close')} disabled={disabled} onClick={onClose}>×</button></header>{children}
  </div></div>;
}
export function activityLabel(event: WorkshopEvent, t: WorkshopText): string {
  const verb = event.action.split('.').at(-1) ?? '';
  const keys: Record<string, WorkshopTextKey> = { created: 'activityCreated', updated: 'activityUpdated', archived: 'activityArchived', restored: 'activityRestored', issued: 'activityIssued', voided: 'activityVoided', converted: 'activityConverted', reversed: 'activityReversed', checked_in: 'activityCheckedIn', status_changed: 'activityStatus', status: 'activityStatus' };
  return t(keys[verb] ?? 'activityRecorded');
}
