import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { SimulationAdapter, calculateInvoiceTotals, formatUsd, localeDirection } from '@dakzo/core';
import type { Locale } from '@dakzo/core';
import { availableQuantity, createWorkspace, loadWorkspace, parseUsd, storageKey, today, uniqueId } from './data';
import type { Appointment, DemoLine, Invoice, Job, JobStatus, Section, Vehicle, Workspace } from './data';
import { translate } from './i18n';
import type { TranslationKey } from './i18n';
import AccountPage from './AccountPage';

type IconName = 'dashboard' | 'calendar' | 'car' | 'briefcase' | 'pulse' | 'sliders' | 'box' | 'receipt' | 'arrow' | 'plus' | 'search' | 'check' | 'close' | 'signal' | 'spark' | 'download' | 'shield' | 'clock';
const iconPaths: Record<IconName, ReactNode> = {
  dashboard: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18M7 15h2m6 0h2"/></>,
  car: <><path d="m4 10 2-5h12l2 5m-16 0h16l1 3v6H3v-6l1-3Z"/><path d="M7 14h1m8 0h1M5 19v2m14-2v2"/></>,
  briefcase: <><rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 12l9 3 9-3m-9 1v4"/></>,
  pulse: <><path d="M2 12h5l3-8 4 16 3-8h5"/></>,
  sliders: <><path d="M5 3v6m0 6v6M12 3v12m0 4v2M19 3v2m0 6v10"/><circle cx="5" cy="12" r="3"/><circle cx="12" cy="17" r="2"/><circle cx="19" cy="8" r="3"/></>,
  box: <><path d="m3 7 9-4 9 4v10l-9 4-9-4V7Zm0 0 9 4 9-4M12 11v10M7 5l10 4"/></>,
  receipt: <><path d="M5 3h14v18l-3-2-4 2-4-2-3 2V3Z"/><path d="M8 7h8m-8 4h8m-8 4h4"/></>,
  arrow: <><path d="M4 12h15m-6-6 6 6-6 6"/></>,
  plus: <><path d="M12 5v14M5 12h14"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  check: <><path d="m5 12 4 4L19 6"/></>,
  close: <><path d="m6 6 12 12M18 6 6 18"/></>,
  signal: <><path d="M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0"/><circle cx="12" cy="20" r=".5"/></>,
  spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>,
  shield: <><path d="m12 3 8 3v6c0 4-3 7-8 9-5-2-8-5-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
};
export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return <svg className={`icon ${className}`} data-icon={name} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>;
}
const nav: { section: Section; icon: IconName }[] = [
  { section: 'dashboard', icon: 'dashboard' }, { section: 'appointments', icon: 'calendar' },
  { section: 'jobs', icon: 'briefcase' }, { section: 'vehicles', icon: 'car' },
  { section: 'diagnostics', icon: 'pulse' }, { section: 'coding', icon: 'sliders' },
  { section: 'inventory', icon: 'box' }, { section: 'invoices', icon: 'receipt' },

];
const jobStatusKeys: Record<JobStatus, TranslationKey> = { inspection: 'statusInspection', working: 'statusWorking', ready: 'statusReady', closed: 'statusClosed' };
const features: { title: TranslationKey; description: TranslationKey; icon: IconName }[] = [
  { title: 'featureMirror', description: 'mirrorDescription', icon: 'car' },
  { title: 'featureWelcome', description: 'welcomeDescription', icon: 'spark' },
  { title: 'featureWindows', description: 'windowsDescription', icon: 'sliders' },
];
type ModalState = { kind: 'job' } | { kind: 'appointment'; id?: string } | { kind: 'part'; jobId: string } | { kind: 'receive'; partId: string } | { kind: 'payment'; invoiceId: string } | { kind: 'coding'; feature: TranslationKey } | { kind: 'vehicle'; vehicleId: string } | { kind: 'invoice'; invoiceId: string } | { kind: 'reset' };

function Modal({ title, closeLabel, onClose, children, wide = false }: { title: string; closeLabel: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const heading = useId();
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    box.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
      if (event.key === 'Tab') {
        const elements = Array.from(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []);
        const first = elements[0]; const last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', handle);
    return () => { document.removeEventListener('keydown', handle); document.body.style.overflow = oldOverflow; previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={`modal ${wide ? 'modal-wide' : ''}`} ref={box} role="dialog" aria-modal="true" aria-labelledby={heading}>
      <header className="modal-header"><h2 id={heading}>{title}</h2><button className="icon-button" onClick={onClose} aria-label={closeLabel}><Icon name="close"/></button></header>
      {children}
    </div>
  </div>;
}

export default function DemoApp({ onExit }: { onExit: () => void }) {
  const [initial] = useState(loadWorkspace);
  const [data, setData] = useState(initial.data);
  const dataRef = useRef(data);
  const [locale, setLocale] = useState<Locale>(() => { try { const saved = localStorage.getItem('dakzo-auto-language'); return saved === 'ar' || saved === 'fr' ? saved : 'en'; } catch { return 'en'; } });
  const [section, setSection] = useState<Section>('dashboard');
  const [query, setQuery] = useState('');
  const [selectedJobId, setSelectedJobId] = useState(data.jobs[0]!.id);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [newVehicle, setNewVehicle] = useState(false);
  const [offline, setOffline] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(initial.storageAvailable);
  const [notice, setNotice] = useState<{ key: TranslationKey; error?: boolean } | null>(initial.recovered ? { key: 'storageRecovered', error: true } : null);
  const [formError, setFormError] = useState<TranslationKey | null>(null);
  const [adapter] = useState(() => new SimulationAdapter());
  const [connected, setConnected] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [calendarDate, setCalendarDate] = useState(today);
  const t = (key: TranslationKey, values: Record<string, string | number> = {}) => translate(locale, key, values);
  const money = (cents: number) => formatUsd(cents, locale);
  const customerLabel = (id: string) => { const c = data.customers.find(customer => customer.id === id)!; return c.name ?? t('sampleCustomer', { number: c.number }); };
  const vehicleFor = (id: string) => data.vehicles.find(vehicle => vehicle.id === id)!;
  const vehicleLabel = (vehicle: Vehicle) => `${vehicle.model} · ${vehicle.year}`;
  const selectedJob = data.jobs.find(job => job.id === selectedJobId) ?? data.jobs[0]!;
  const selectedVehicle = vehicleFor(selectedJob.vehicleId);
  const currentInvoice = data.invoices.find(invoice => invoice.jobId === selectedJob.id);
  const lineLabel = (line: DemoLine) => line.labelKey ? t(line.labelKey) : line.description;
  const dateLabel = (date: string, withTime = false) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...(withTime ? { timeStyle: 'short' as const } : {}) }).format(new Date(date.length === 10 ? `${date}T12:00:00` : date));
  const change = (updater: (state: Workspace) => Workspace, message?: TranslationKey) => {
    const next = updater(dataRef.current);
    dataRef.current = next;
    setData(next);
    if (message) setNotice({ key: message });
  };
  const openModal = (next: ModalState) => { setFormError(null); setNewVehicle(false); setModal(next); };
  const navigate = (next: Section) => { setQuery(''); setSection(next); };
  const openJob = (jobId: string) => { setSelectedJobId(jobId); navigate('jobs'); setModal(null); };
  const matches = (value: string) => value.toLocaleLowerCase(locale).includes(query.toLocaleLowerCase(locale).trim());
  const visibleJobs = data.jobs.filter(job => matches(`${job.reference} ${vehicleLabel(vehicleFor(job.vehicleId))} ${customerLabel(vehicleFor(job.vehicleId).customerId)}`));

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDirection(locale);
    try { localStorage.setItem('dakzo-auto-language', locale); } catch { /* Device storage is optional for the demo. */ }
  }, [locale]);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(data)); setStorageAvailable(true); } catch { setStorageAvailable(false); }
  }, [data]);
  useEffect(() => { if (!notice) return; const timeout = setTimeout(() => setNotice(null), 5500); return () => clearTimeout(timeout); }, [notice]);
  useEffect(() => () => { void adapter.disconnect(); }, [adapter]);

  const partAvailable = (partId: string) => availableQuantity(data, data.parts.find(part => part.id === partId)!);
  const createInvoice = (jobId: string) => {
    const job = dataRef.current.jobs.find(item => item.id === jobId)!;
    const existing = dataRef.current.invoices.find(invoice => invoice.jobId === jobId);
    if (existing) { openModal({ kind: 'invoice', invoiceId: existing.id }); return; }
    if (!job.lines.length) { setNotice({ key: 'noInvoiceLines', error: true }); return; }
    const invoice: Invoice = { id: uniqueId(), reference: `INV-DEMO-${String(dataRef.current.nextInvoiceNumber).padStart(3, '0')}`, jobId, issuedAt: new Date().toISOString(), lines: job.lines.map(line => ({ ...line })), payments: [] };
    calculateInvoiceTotals(invoice.lines);
    change(state => ({ ...state, invoices: [...state.invoices, invoice], nextInvoiceNumber: state.nextInvoiceNumber + 1 }), 'invoiceCreated');
    openModal({ kind: 'invoice', invoiceId: invoice.id });
  };
  const updateJobStatus = (jobId: string, status: JobStatus) => {
    if (status === 'closed') {
      const invoice = data.invoices.find(item => item.jobId === jobId);
      if (!invoice) { setNotice({ key: 'invoiceRequired', error: true }); return; }
      if (calculateInvoiceTotals(invoice.lines, invoice.payments).balanceCents > 0) { setNotice({ key: 'paymentRequired', error: true }); return; }
    }
    change(state => ({ ...state, jobs: state.jobs.map(job => job.id === jobId ? { ...job, status } : job) }), 'stateUpdated');
  };
  const addAssessment = () => {
    if (currentInvoice) return;
    change(state => ({
      ...state, jobs: state.jobs.map(job => job.id === selectedJob.id && !job.lines.some(line => line.id === `service-${job.id}`) ? { ...job, lines: [...job.lines, { id: `service-${job.id}`, description: 'Diagnostic assessment', labelKey: 'assessment', quantity: 1, unitPriceCents: 4500 }] } : job),
    }), 'assessmentAdded');
  };
  const issuePart = (jobId: string, partId: string) => {
    const state = dataRef.current;
    const job = state.jobs.find(item => item.id === jobId)!;
    const part = state.parts.find(item => item.id === partId)!;
    if (state.invoices.some(invoice => invoice.jobId === jobId) || job.lines.some(line => line.partId === partId)) return;
    if (availableQuantity(state, part) < 1) { setFormError('outOfStock'); return; }
    const movementId = `issue-${jobId}-${partId}`;
    change(current => ({
      ...current, movements: [...current.movements, { id: movementId, partId, delta: -1, jobId, recordedAt: new Date().toISOString() }],
      jobs: current.jobs.map(item => item.id === jobId ? { ...item, lines: [...item.lines, { id: `part-${jobId}-${partId}`, description: part.sku, labelKey: part.nameKey, partId, quantity: 1, unitPriceCents: part.unitPriceCents }] } : item),
    }), 'partIssued');
  };
  const payInvoice = (invoiceId: string, cents: number) => {
    const invoice = dataRef.current.invoices.find(item => item.id === invoiceId)!;
    const balance = calculateInvoiceTotals(invoice.lines, invoice.payments).balanceCents;
    if (cents > balance) { setFormError('overpayment'); return false; }
    const payment = { id: uniqueId(), amountCents: cents, recordedAt: new Date().toISOString() };
    calculateInvoiceTotals(invoice.lines, [...invoice.payments, payment]);
    change(state => ({ ...state, invoices: state.invoices.map(item => item.id === invoiceId ? { ...item, payments: [...item.payments, payment] } : item) }), 'paymentSaved');
    return true;
  };
  const runScan = async () => {
    if (!connected) { setNotice({ key: 'connectionRequired', error: true }); return; }
    setScanning(true);
    const jobId = selectedJob.id;
    try {
      const raw = await adapter.scan();
      change(state => ({ ...state, scans: [...state.scans, { id: uniqueId(), jobId, raw }] }), 'scanReady');
    } catch { setNotice({ key: 'connectionRequired', error: true }); }
    finally { setScanning(false); }
  };
  const connectAdapter = async () => {
    if (connected) { await adapter.disconnect(); setConnected(false); }
    else { await adapter.connect(); setConnected(true); }
  };
  const submitJob = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const complaint = String(form.get('complaint') ?? '').trim();
    const model = String(form.get('model') ?? '').trim();
    const name = String(form.get('customerName') ?? '').trim();
    const year = Number(form.get('year'));
    if (!complaint || (newVehicle && (!model || !name || !Number.isInteger(year) || year < 2013 || year > 2027))) { setFormError('invalidJob'); return; }
    let vehicleId = String(form.get('vehicleId') ?? selectedVehicle.id);
    const customerId = uniqueId();
    const newVehicleId = uniqueId();
    if (newVehicle) vehicleId = newVehicleId;
    const job: Job = { id: uniqueId(), reference: `JOB-${String(dataRef.current.nextJobNumber).padStart(3, '0')}`, vehicleId, status: 'inspection', complaint, technician: 1, notes: '', lines: [] };
    change(state => ({
      ...state, customers: newVehicle ? [...state.customers, { id: customerId, name, number: String(state.customers.length + 1).padStart(2, '0') }] : state.customers,
      vehicles: newVehicle ? [...state.vehicles, { id: newVehicleId, model, year, customerId }] : state.vehicles,
      jobs: [...state.jobs, job], nextJobNumber: state.nextJobNumber + 1,
    }), 'jobCreated');
    openJob(job.id);
  };
  const submitAppointment = (event: FormEvent<HTMLFormElement>, existing?: Appointment) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const appointment: Appointment = { id: existing?.id ?? uniqueId(), vehicleId: existing?.jobId ? existing.vehicleId : String(form.get('vehicleId')), date: String(form.get('date')), time: String(form.get('time')), service: String(form.get('service')).trim(), status: existing?.status ?? 'booked', jobId: existing?.jobId ?? null };
    if (!appointment.service || !appointment.date || !appointment.time) return;
    change(state => ({ ...state, appointments: existing ? state.appointments.map(item => item.id === existing.id ? appointment : item) : [...state.appointments, appointment] }), 'bookingSaved');
    setModal(null);
  };
  const checkIn = (appointment: Appointment) => {
    if (appointment.jobId) {
      change(state => ({ ...state, appointments: state.appointments.map(item => item.id === appointment.id ? { ...item, status: 'checkedIn' } : item) }), 'appointmentCheckedIn');
      openJob(appointment.jobId);
      return;
    }
    const job: Job = { id: uniqueId(), reference: `JOB-${String(dataRef.current.nextJobNumber).padStart(3, '0')}`, vehicleId: appointment.vehicleId, status: 'inspection', complaint: appointment.serviceKey ? t(appointment.serviceKey) : appointment.service, technician: 1, notes: '', lines: [] };
    change(state => ({ ...state, jobs: [...state.jobs, job], nextJobNumber: state.nextJobNumber + 1, appointments: state.appointments.map(item => item.id === appointment.id ? { ...item, status: 'checkedIn', jobId: job.id } : item) }), 'appointmentCheckedIn');
    openJob(job.id);
  };

  const linesTable = (lines: DemoLine[]) => <div className="table-wrap"><table><thead><tr><th>{t('service')}</th><th className="number">{t('quantity')}</th><th className="number">{t('unitPrice')}</th><th className="number">{t('amount')}</th></tr></thead><tbody>{lines.map(line => <tr key={line.id}><td>{lineLabel(line)}</td><td className="number">{line.quantity}</td><td className="number money">{money(line.unitPriceCents)}</td><td className="number money">{money(line.quantity * line.unitPriceCents)}</td></tr>)}</tbody></table>{!lines.length && <div className="empty">{t('noLines')}</div>}</div>;
  const jobRows = (jobs: Job[]) => <div className="table-wrap"><table><thead><tr><th>{t('job')}</th><th>{t('vehicle')}</th><th>{t('customer')}</th><th>{t('status')}</th><th className="number">{t('total')}</th><th><span className="sr-only">{t('action')}</span></th></tr></thead><tbody>{jobs.map(job => <tr key={job.id}><td><span className="code">{job.reference}</span></td><td><strong>{vehicleFor(job.vehicleId).model}</strong><small>{vehicleFor(job.vehicleId).year}</small></td><td>{customerLabel(vehicleFor(job.vehicleId).customerId)}</td><td><span className={`badge ${job.status}`}>{t(jobStatusKeys[job.status])}</span></td><td className="number money">{money(calculateInvoiceTotals(job.lines).totalCents)}</td><td><button className="table-action" onClick={() => openJob(job.id)} aria-label={`${t('openJob')} ${job.reference}`}><Icon name="arrow"/></button></td></tr>)}</tbody></table>{!jobs.length && <div className="empty">{t('emptySearch')}</div>}</div>;
  const jobSelector = <label className="inline-field"><span>{t('selectedJob')}</span><select value={selectedJob.id} onChange={event => setSelectedJobId(event.target.value)}>{data.jobs.map(job => <option key={job.id} value={job.id}>{job.reference} · {vehicleLabel(vehicleFor(job.vehicleId))}</option>)}</select></label>;
  const statusBadge = (invoice: Invoice) => {
    const total = calculateInvoiceTotals(invoice.lines, invoice.payments);
    return <span className={`badge ${total.balanceCents === 0 ? 'ready' : total.paidCents ? 'working' : 'inspection'}`}>{t(total.balanceCents === 0 ? 'paid' : total.paidCents ? 'partiallyPaid' : 'unpaid')}</span>;
  };
  const invoiceContent = (invoice: Invoice) => {
    const job = data.jobs.find(item => item.id === invoice.jobId)!;
    const vehicle = vehicleFor(job.vehicleId);
    const totals = calculateInvoiceTotals(invoice.lines, invoice.payments);
    return <div className="invoice-content">
      <div className="invoice-brand"><div className="brand-lockup"><div className="brand-symbol">D<span/></div><div><strong>DAKZO<span>AUTO</span></strong><small>{t('demoInvoice')}</small></div></div>{statusBadge(invoice)}</div>
      <div className="invoice-metadata"><div><small>{t('invoice')}</small><h3 className="code">{invoice.reference}</h3><span>{dateLabel(invoice.issuedAt)}</span></div><div><small>{t('issuedFor')}</small><strong>{customerLabel(vehicle.customerId)}</strong><span>{vehicleLabel(vehicle)}</span><span className="code">{job.reference}</span></div></div>
      {linesTable(invoice.lines)}
      <div className="invoice-totals"><div><span>{t('total')}</span><strong>{money(totals.totalCents)}</strong></div><div><span>{t('paidAmount')}</span><strong>{money(totals.paidCents)}</strong></div><div className="remaining"><span>{t('remaining')}</span><strong>{money(totals.balanceCents)}</strong></div></div>
      <div className="invoice-payments"><h4>{t('payments')}</h4>{invoice.payments.length ? invoice.payments.map(payment => <div className="payment-row" key={payment.id}><span>{dateLabel(payment.recordedAt, true)}</span><strong>{money(payment.amountCents)}</strong></div>) : <p>{t('noPayments')}</p>}</div>
      <p className="caption">{t('invoiceNote')} {t('noTax')}</p>
      <div className="modal-actions no-print"><button className="button secondary" onClick={() => window.print()}><Icon name="download"/>{t('printInvoice')}</button>{totals.balanceCents > 0 && <button className="button primary" onClick={() => openModal({ kind: 'payment', invoiceId: invoice.id })}>{t('recordPayment')}</button>}</div>
    </div>;
  };

  const renderDashboard = () => {
    const active = data.jobs.filter(job => job.status !== 'closed');
    const due = data.invoices.reduce((sum, invoice) => sum + calculateInvoiceTotals(invoice.lines, invoice.payments).balanceCents, 0);
    const upcoming = data.appointments.filter(appointment => appointment.date === today() && appointment.status !== 'cancelled').sort((a, b) => a.time.localeCompare(b.time));
    return <>
      <section className="hero-card"><div><span className="eyebrow">{t('heroEyebrow')}</span><h2>{t('heroTitle')}</h2><p>{t('heroBody')}</p><button className="button hero-button" onClick={() => navigate('diagnostics')}>{t('startInspection')}<Icon name="arrow"/></button></div><div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="car-illustration"><Icon name="car"/><span className="art-dot dot-one"/><span className="art-dot dot-two"/><span className="art-label">DAKZO AUTO</span></div><div className="art-chip"><Icon name="pulse"/><span>01 / 03</span></div></div></section>
      <div className="stats-grid">
        {([{ label: 'activeJobs', value: String(active.length).padStart(2, '0'), icon: 'briefcase' }, { label: 'outstanding', value: money(due), icon: 'receipt' }, { label: 'registeredVehicles', value: String(data.vehicles.length).padStart(2, '0'), icon: 'car' }, { label: 'lowStock', value: String(data.parts.filter(part => availableQuantity(data, part) <= part.minimum).length).padStart(2, '0'), icon: 'box' }] as { label: TranslationKey; value: string; icon: IconName }[]).map(stat => <section className="stat-card" key={stat.label}><div className="stat-top"><span>{t(stat.label)}</span><Icon name={stat.icon}/></div><strong>{stat.value}</strong><small>{t('activeDemo')}</small></section>)}
      </div>
      <div className="dashboard-grid"><section className="panel work-panel"><header className="panel-heading"><div><span className="eyebrow muted">{t('currentWork')}</span><h2>{t('jobs')}</h2></div><button className="text-button" onClick={() => navigate('jobs')}>{t('viewAll')}<Icon name="arrow"/></button></header>{jobRows(active.slice(0, 5))}</section><section className="panel schedule-panel"><header className="panel-heading"><h2>{t('todaySchedule')}</h2><button className="icon-button" onClick={() => openModal({ kind: 'appointment' })} aria-label={t('newAppointment')}><Icon name="plus"/></button></header><div className="schedule-list">{upcoming.map(appointment => <div className="schedule-item" key={appointment.id}><div className="schedule-time" dir="ltr">{appointment.time}</div><div><strong>{vehicleFor(appointment.vehicleId).model}</strong><small>{customerLabel(vehicleFor(appointment.vehicleId).customerId)}</small><span className={`badge ${appointment.status === 'checkedIn' ? 'ready' : 'neutral'}`}>{t(appointment.status)}</span></div><button className="icon-button" onClick={() => appointment.jobId ? openJob(appointment.jobId) : checkIn(appointment)} aria-label={t('openJob')}><Icon name="arrow"/></button></div>)}{!upcoming.length && <p className="empty">{t('noAppointments')}</p>}</div><button className="button secondary full-width" onClick={() => navigate('appointments')}><Icon name="calendar"/>{t('appointments')}</button></section></div>
    </>;
  };
  const renderJobs = () => <div className="jobs-layout"><aside className="panel job-list"><div className="panel-heading"><h2>{t('allJobs')}</h2><span className="count">{visibleJobs.length}</span></div>{visibleJobs.map(job => <button className={`job-list-item ${selectedJob.id === job.id ? 'selected' : ''}`} key={job.id} onClick={() => setSelectedJobId(job.id)}><span className="row-between"><span className="code">{job.reference}</span><span className={`status-dot ${job.status}`}/></span><strong>{vehicleFor(job.vehicleId).model}</strong><small>{customerLabel(vehicleFor(job.vehicleId).customerId)}</small><span className={`badge ${job.status}`}>{t(jobStatusKeys[job.status])}</span></button>)}{!visibleJobs.length && <p className="empty">{t('emptySearch')}</p>}</aside><div className="job-detail">
    <section className="panel"><header className="job-detail-header"><div><span className="code">{selectedJob.reference}</span><h2>{selectedVehicle.model}</h2><p>{selectedVehicle.year} · {customerLabel(selectedVehicle.customerId)}</p></div><span className={`badge ${selectedJob.status}`}>{t(jobStatusKeys[selectedJob.status])}</span></header><div className="job-summary"><div><small>{t('complaint')}</small><strong>{selectedJob.complaintKey ? t(selectedJob.complaintKey) : selectedJob.complaint}</strong></div><div><small>{t('assigned')}</small><strong>{t('technician', { number: selectedJob.technician })}</strong></div></div><div className="job-stage-actions"><button className="button secondary" onClick={() => navigate('diagnostics')}><Icon name="pulse"/>{t('openDiagnostics')}</button>{selectedJob.status === 'closed' ? <button className="button secondary" onClick={() => updateJobStatus(selectedJob.id, 'working')}>{t('reopenJob')}</button> : <button className="button secondary" onClick={() => updateJobStatus(selectedJob.id, selectedJob.status === 'ready' ? 'closed' : 'ready')}>{t(selectedJob.status === 'ready' ? 'closeJob' : 'markReady')}</button>}</div></section>
    <section className="panel"><header className="panel-heading"><h2>{t('servicesParts')}</h2><span className="count">{selectedJob.lines.length}</span></header>{linesTable(selectedJob.lines)}<div className="job-line-actions"><button className="button secondary small" disabled={!!currentInvoice || selectedJob.lines.some(line => line.id === `service-${selectedJob.id}`)} onClick={addAssessment}><Icon name="plus"/>{t('addAssessment')}</button><button className="button secondary small" disabled={!!currentInvoice} onClick={() => openModal({ kind: 'part', jobId: selectedJob.id })}><Icon name="box"/>{t('addPart')}</button></div>{currentInvoice && <p className="caption inset">{t('invoicedLocked')}</p>}<div className="job-total"><div><small>{t('jobTotal')}</small><strong>{money(calculateInvoiceTotals(selectedJob.lines).totalCents)}</strong></div><button className="button primary" onClick={() => createInvoice(selectedJob.id)}><Icon name="receipt"/>{t(currentInvoice ? 'openInvoice' : 'generateInvoice')}</button></div></section>
    <section className="panel notes-panel"><h2>{t('jobNotes')}</h2><form key={selectedJob.id} onSubmit={event => { event.preventDefault(); const notes = String(new FormData(event.currentTarget).get('notes') ?? ''); change(state => ({ ...state, jobs: state.jobs.map(job => job.id === selectedJob.id ? { ...job, notes } : job) }), 'noteSaved'); }}><textarea aria-label={t('jobNotes')} name="notes" placeholder={t('notesPlaceholder')} defaultValue={selectedJob.notes} rows={3}/><button className="button secondary small" type="submit">{t('saveNote')}</button></form></section>
  </div></div>;
  const renderVehicles = () => <div className="vehicle-grid">{data.vehicles.filter(vehicle => matches(`${vehicleLabel(vehicle)} ${customerLabel(vehicle.customerId)}`)).map(vehicle => <article className="panel vehicle-card" key={vehicle.id}><div className="vehicle-icon"><Icon name="car"/></div><span className="vehicle-year">{vehicle.year}</span><h2>{vehicle.model}</h2><p>{customerLabel(vehicle.customerId)}</p><dl><div><dt>{t('vehicleId')}</dt><dd className="code">{vehicle.id.startsWith('vehicle-') ? `DEMO-00${vehicle.id.at(-1)}` : 'DEMO'}</dd></div><div><dt>{t('vin')}</dt><dd>{t('notRecorded')}</dd></div></dl><button className="button secondary full-width" onClick={() => openModal({ kind: 'vehicle', vehicleId: vehicle.id })}>{t('openProfile')}<Icon name="arrow"/></button></article>)}</div>;
  const renderDiagnostics = () => {
    const scan = data.scans.filter(item => item.jobId === selectedJob.id).at(-1);
    return <><div className="workspace-selector">{jobSelector}<span className="badge neutral">{t('scanCount', { count: data.scans.filter(item => item.jobId === selectedJob.id).length })}</span></div><div className="diagnostic-grid"><section className="panel adapter-panel"><div className="adapter-visual"><div className={`adapter-symbol ${connected ? 'is-connected' : ''}`}><Icon name="pulse"/></div></div><span className={`badge ${connected ? 'ready' : 'neutral'}`}>{t(connected ? 'connected' : 'disconnected')}</span><h2>{t('virtualAdapter')}</h2><p>{t('adapterDescription')}</p><button className="button secondary full-width" onClick={() => void connectAdapter()} disabled={scanning}><Icon name="signal"/>{t(connected ? 'disconnect' : 'connect')}</button><button className="button primary full-width" onClick={() => void runScan()} disabled={!connected || scanning}><Icon name="pulse"/>{t(scanning ? 'scanning' : 'runScan')}</button><small>{t('noVehicleCommands')}</small></section><div className="scan-panels"><section className="panel"><header className="panel-heading"><div><span className="eyebrow muted">{t('resultScope')}</span><h2>{t('scanScope')}</h2></div><span className="badge amber">{t('sampleScan')}</span></header>{scan ? <><div className="finding"><div className="finding-icon">!</div><div><strong className="code">{scan.raw.faults[0]?.code ?? 'DEMO-001'}</strong><h3>{t('fictionalFinding')}</h3><p>{t('stored')} · {dateLabel(scan.raw.capturedAt, true)}</p></div></div><div className="scan-notice"><Icon name="shield"/><p>{t('scanDisclaimer')}</p></div></> : <div className="empty scan-empty"><Icon name="pulse"/><p>{t('scanEmpty')}</p></div>}</section><section className="panel"><header className="panel-heading"><h2>{t('readings')}</h2></header><div className="reading-grid">{([{ key: 'engineSpeed', id: 'engine-speed', unit: 'rpm' }, { key: 'coolant', id: 'coolant-temperature', unit: '°C' }] as { key: TranslationKey; id: string; unit: string }[]).map(reading => <div className="reading-card" key={reading.id}><small>{t(reading.key)}</small><strong>{scan?.raw.readings.find(value => value.id === reading.id)?.value ?? '—'}<span>{reading.unit}</span></strong><div className="reading-bars" aria-hidden="true">{[28, 40, 33, 55, 42, 58, 49, 62, 58, 68, 57, 63].map((height, index) => <i key={index} style={{ height: scan ? `${height}%` : '12%', opacity: scan ? 1 : .28 }}/>)}</div></div>)}</div><p className="caption inset">{t('scanDisclaimer')}</p></section></div></div></>;
  };
  const renderCoding = () => <><div className="workspace-selector">{jobSelector}<span className="badge amber">{t('planned')}</span></div><div className="info-banner"><Icon name="shield"/><div><strong>{t('codingExamples')}</strong><p>{t('coverageNotice')}</p></div></div><div className="feature-grid">{features.map(feature => <article className="panel feature-card" key={feature.title}><div className="feature-top"><div className="feature-icon"><Icon name={feature.icon}/></div><span className="badge amber">{t('planned')}</span></div><h2>{t(feature.title)}</h2><p>{t(feature.description)}</p><button className="button secondary full-width" onClick={() => openModal({ kind: 'coding', feature: feature.title })}>{t('previewWorkflow')}<Icon name="arrow"/></button></article>)}</div><p className="caption">{t('noCodingClaims')} {t('codingNotImplemented')}</p></>;
  const renderInventory = () => <><section className="panel"><header className="panel-heading"><h2>{t('inventory')}</h2><span className="badge neutral">{t('demo')}</span></header><p className="caption inset">{t('partDemoNote')}</p><div className="table-wrap"><table><thead><tr><th>{t('item')}</th><th>{t('reference')}</th><th className="number">{t('available')}</th><th className="number">{t('unitPrice')}</th><th>{t('status')}</th><th><span className="sr-only">{t('action')}</span></th></tr></thead><tbody>{data.parts.filter(part => matches(`${t(part.nameKey)} ${part.sku}`)).map(part => { const quantity = availableQuantity(data, part); return <tr key={part.id}><td><strong>{t(part.nameKey)}</strong></td><td className="code">{part.sku}</td><td className="number strong">{quantity}</td><td className="number money">{money(part.unitPriceCents)}</td><td><span className={`badge ${quantity <= part.minimum ? 'amber' : 'ready'}`}>{t(quantity <= part.minimum ? 'replenish' : 'inStock')}</span></td><td><button className="button secondary small" onClick={() => openModal({ kind: 'receive', partId: part.id })}><Icon name="plus"/>{t('receive')}</button></td></tr>; })}</tbody></table></div></section><section className="panel movement-panel"><header className="panel-heading"><h2>{t('stockMovements')}</h2></header>{data.movements.length ? <div className="table-wrap"><table><thead><tr><th>{t('item')}</th><th>{t('action')}</th><th>{t('job')}</th><th className="number">{t('quantity')}</th><th>{t('date')}</th></tr></thead><tbody>{[...data.movements].reverse().map(movement => <tr key={movement.id}><td>{t(data.parts.find(part => part.id === movement.partId)!.nameKey)}</td><td>{t(movement.delta < 0 ? 'movementIssue' : 'movementReceipt')}</td><td className="code">{data.jobs.find(job => job.id === movement.jobId)?.reference ?? '—'}</td><td className="number">{movement.delta > 0 ? '+' : ''}{movement.delta}</td><td>{dateLabel(movement.recordedAt, true)}</td></tr>)}</tbody></table></div> : <p className="empty">{t('noMovements')}</p>}</section></>;
  const renderInvoices = () => <section className="panel"><div className="table-wrap"><table><thead><tr><th>{t('invoice')}</th><th>{t('customer')}</th><th>{t('status')}</th><th className="number">{t('total')}</th><th className="number">{t('balance')}</th><th><span className="sr-only">{t('action')}</span></th></tr></thead><tbody>{data.invoices.filter(invoice => { const job = data.jobs.find(item => item.id === invoice.jobId)!; return matches(`${invoice.reference} ${customerLabel(vehicleFor(job.vehicleId).customerId)}`); }).map(invoice => { const job = data.jobs.find(item => item.id === invoice.jobId)!; const totals = calculateInvoiceTotals(invoice.lines, invoice.payments); return <tr key={invoice.id}><td><strong className="code">{invoice.reference}</strong><small>{dateLabel(invoice.issuedAt)}</small></td><td>{customerLabel(vehicleFor(job.vehicleId).customerId)}<small>{vehicleFor(job.vehicleId).model}</small></td><td>{statusBadge(invoice)}</td><td className="number money">{money(totals.totalCents)}</td><td className="number money strong">{money(totals.balanceCents)}</td><td><button className="button secondary small" onClick={() => openModal({ kind: 'invoice', invoiceId: invoice.id })}>{t('viewInvoice')}<Icon name="arrow"/></button></td></tr>; })}</tbody></table>{!data.invoices.length && <p className="empty">{t('noInvoices')}</p>}</div></section>;
  const renderAppointments = () => {
    const appointments = data.appointments.filter(appointment => appointment.date === calendarDate && matches(`${vehicleLabel(vehicleFor(appointment.vehicleId))} ${customerLabel(vehicleFor(appointment.vehicleId).customerId)}`)).sort((a, b) => a.time.localeCompare(b.time));
    return <section className="panel"><header className="panel-heading"><label className="inline-field"><span>{t('date')}</span><input type="date" value={calendarDate} onChange={event => setCalendarDate(event.target.value)}/></label><button className="button primary" onClick={() => openModal({ kind: 'appointment' })}><Icon name="plus"/>{t('newAppointment')}</button></header><div className="appointment-list">{appointments.map(appointment => <article className="appointment-card" key={appointment.id}><div className="appointment-time" dir="ltr">{appointment.time}</div><div className="appointment-info"><strong>{vehicleFor(appointment.vehicleId).model}</strong><span>{customerLabel(vehicleFor(appointment.vehicleId).customerId)}</span><small>{appointment.serviceKey ? t(appointment.serviceKey) : appointment.service}</small></div><span className={`badge ${appointment.status === 'checkedIn' ? 'ready' : appointment.status === 'cancelled' ? 'neutral' : 'inspection'}`}>{t(appointment.status)}</span><div className="appointment-actions">{appointment.status === 'booked' && <><button className="button secondary small" onClick={() => openModal({ kind: 'appointment', id: appointment.id })}>{t('reschedule')}</button><button className="button primary small" onClick={() => checkIn(appointment)}>{t('checkIn')}</button><button className="icon-button" aria-label={t('cancelAppointment')} onClick={() => change(state => ({ ...state, appointments: state.appointments.map(item => item.id === appointment.id ? { ...item, status: 'cancelled' } : item) }), 'appointmentCancelled')}><Icon name="close"/></button></>}{appointment.status === 'checkedIn' && appointment.jobId && <button className="button secondary small" onClick={() => openJob(appointment.jobId!)}>{t('openJob')}<Icon name="arrow"/></button>}</div></article>)}{!appointments.length && <p className="empty">{t('noAppointments')}</p>}</div></section>;
  };
  const renderModal = () => {
    if (!modal) return null;
    let title: string; let body: ReactNode; let wide = false;
    const formActions = (submitLabel: TranslationKey = 'save') => <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setModal(null)}>{t('cancel')}</button><button type="submit" className="button primary">{t(submitLabel)}</button></div>;
    const error = formError && <p className="form-error" role="alert">{t(formError)}</p>;
    if (modal.kind === 'job') {
      title = t('newJob');
      body = <form className="form" onSubmit={submitJob}><div className="segmented"><button type="button" className={!newVehicle ? 'selected' : ''} onClick={() => setNewVehicle(false)}>{t('existingVehicle')}</button><button type="button" className={newVehicle ? 'selected' : ''} onClick={() => setNewVehicle(true)}>{t('newVehicle')}</button></div>{newVehicle ? <><label>{t('customerName')}<input name="customerName" required maxLength={100} placeholder={t('customerPlaceholder')}/></label><label>{t('model')}<input name="model" required maxLength={100} placeholder={t('modelPlaceholder')}/></label><label>{t('modelYear')}<input name="year" type="number" min="2013" max="2027" defaultValue="2019" required/></label></> : <label>{t('chooseVehicle')}<select name="vehicleId" defaultValue={selectedVehicle.id}>{data.vehicles.map(vehicle => <option value={vehicle.id} key={vehicle.id}>{vehicleLabel(vehicle)} · {customerLabel(vehicle.customerId)}</option>)}</select></label>}<label>{t('complaint')}<textarea name="complaint" rows={3} maxLength={1000} placeholder={t('complaintPlaceholder')} required/></label>{error}{formActions('createJob')}</form>;
    } else if (modal.kind === 'appointment') {
      const existing = data.appointments.find(appointment => appointment.id === modal.id);
      title = t(existing ? 'reschedule' : 'newAppointment');
      body = <form className="form" onSubmit={event => submitAppointment(event, existing)}><label>{t('vehicle')}<select name="vehicleId" defaultValue={existing?.vehicleId ?? selectedVehicle.id} disabled={Boolean(existing?.jobId)}>{data.vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}</select></label><div className="form-grid"><label>{t('date')}<input name="date" type="date" defaultValue={existing?.date ?? calendarDate} required/></label><label>{t('time')}<input name="time" type="time" defaultValue={existing?.time ?? '09:00'} required/></label></div><label>{t('service')}<input name="service" placeholder={t('servicePlaceholder')} defaultValue={existing?.serviceKey ? t(existing.serviceKey) : existing?.service} required maxLength={160}/></label>{formActions()}</form>;
    } else if (modal.kind === 'part') {
      const job = data.jobs.find(item => item.id === modal.jobId)!;
      title = t('addPart');
      body = <div className="modal-body"><p className="caption">{t('partDemoNote')}</p>{data.parts.map(part => { const added = job.lines.some(line => line.partId === part.id); return <div className="part-picker" key={part.id}><div><strong>{t(part.nameKey)}</strong><small>{part.sku} · {partAvailable(part.id)} {t('available')}</small><span className="money">{money(part.unitPriceCents)}</span></div><button className="button secondary small" disabled={added || partAvailable(part.id) < 1} onClick={() => issuePart(job.id, part.id)}>{added ? <Icon name="check"/> : <Icon name="plus"/>}{t(added ? 'alreadyAdded' : 'issuePart')}</button></div>; })}{error}</div>;
    } else if (modal.kind === 'receive') {
      const part = data.parts.find(item => item.id === modal.partId)!;
      title = t('receiveTitle');
      body = <form className="form" onSubmit={event => { event.preventDefault(); const quantity = Number(new FormData(event.currentTarget).get('quantity')); if (!Number.isSafeInteger(quantity) || quantity < 1 || !Number.isSafeInteger(quantity + partAvailable(part.id))) { setFormError('invalidQuantity'); return; } change(state => ({ ...state, movements: [...state.movements, { id: uniqueId(), partId: part.id, delta: quantity, jobId: null, recordedAt: new Date().toISOString() }] }), 'stockReceived'); setModal(null); }}><div className="form-summary"><strong>{t(part.nameKey)}</strong><span className="code">{part.sku}</span></div><label>{t('receiveQuantity')}<input type="number" name="quantity" defaultValue="1" min="1" step="1" required/></label>{error}{formActions()}</form>;
    } else if (modal.kind === 'payment') {
      const invoice = data.invoices.find(item => item.id === modal.invoiceId)!;
      const balance = calculateInvoiceTotals(invoice.lines, invoice.payments).balanceCents;
      title = t('recordPayment');
      body = <form className="form" onSubmit={event => { event.preventDefault(); const cents = parseUsd(String(new FormData(event.currentTarget).get('amount'))); if (cents === null) { setFormError('invalidPayment'); return; } if (payInvoice(invoice.id, cents)) openModal({ kind: 'invoice', invoiceId: invoice.id }); }}><div className="payment-summary"><span>{t('remaining')}</span><strong>{money(balance)}</strong><small className="code">{invoice.reference}</small></div><label>{t('paymentAmount')}<input name="amount" inputMode="decimal" defaultValue={(balance / 100).toFixed(2)} required/></label>{error}{formActions('recordPayment')}</form>;
    } else if (modal.kind === 'coding') {
      title = t('codingPreview');
      body = <div className="modal-body"><span className="badge amber">{t('planned')}</span><h3>{t(modal.feature)}</h3><p>{t('verificationNeeded')}</p><div className="coding-values"><div><small>{t('currentSetting')}</small><strong>{t('disabled')}</strong></div><Icon name="arrow"/><div><small>{t('proposedSetting')}</small><strong>{t('enabled')}</strong></div></div><p className="caption">{t('illustrativeValues')}</p><h4>{t('requirements')}</h4><ul className="requirements-list">{(['requireHardware', 'requireAccess', 'requireRecovery'] as TranslationKey[]).map(key => <li key={key}><Icon name="shield"/>{t(key)}</li>)}</ul><div className="info-banner compact"><Icon name="shield"/><p>{t('codingNotImplemented')}</p></div></div>;
    } else if (modal.kind === 'vehicle') {
      const vehicle = vehicleFor(modal.vehicleId);
      title = vehicleLabel(vehicle); wide = true;
      body = <div className="modal-body"><div className="profile-header"><div className="vehicle-icon"><Icon name="car"/></div><div><h3>{customerLabel(vehicle.customerId)}</h3><p>{t('vin')} · {t('notRecorded')}</p></div></div><h3>{t('history')}</h3>{jobRows(data.jobs.filter(job => job.vehicleId === vehicle.id))}</div>;
    } else if (modal.kind === 'invoice') {
      title = t('invoiceDetail'); wide = true;
      body = invoiceContent(data.invoices.find(invoice => invoice.id === modal.invoiceId)!);
    } else {
      title = t('resetTitle');
      body = <div className="modal-body"><p>{t('resetDescription')}</p><div className="modal-actions"><button className="button secondary" onClick={() => setModal(null)}>{t('cancel')}</button><button className="button primary" onClick={() => { const fresh = createWorkspace(); change(() => fresh, 'resetDone'); setSelectedJobId(fresh.jobs[0]!.id); setModal(null); void adapter.disconnect(); setConnected(false); setOffline(false); navigate('dashboard'); }}>{t('resetConfirm')}</button></div></div>;
    }
    return <Modal key={modal.kind} title={title} closeLabel={t('close')} onClose={() => setModal(null)} wide={wide}>{body}</Modal>;
  };
  const subtitles: Record<Section, TranslationKey> = { dashboard: 'overviewSubtitle', appointments: 'scheduleSubtitle', vehicles: 'vehiclesSubtitle', jobs: 'jobsSubtitle', diagnostics: 'diagnosticSubtitle', coding: 'codingSubtitle', inventory: 'inventorySubtitle', invoices: 'invoicesSubtitle', account: 'accountSubtitle' };
  const screens: Record<Section, () => ReactNode> = { dashboard: renderDashboard, appointments: renderAppointments, vehicles: renderVehicles, jobs: renderJobs, diagnostics: renderDiagnostics, coding: renderCoding, inventory: renderInventory, invoices: renderInvoices, account: () => <AccountPage locale={locale}/> };

  return <div className="app-shell">
    <aside className="sidebar"><a className="brand-lockup" href="#dashboard" onClick={event => { event.preventDefault(); navigate('dashboard'); }}><div className="brand-symbol">D<span/></div><div><strong>DAKZO<span>AUTO</span></strong><small>{t('workspace')}</small></div></a><div className="workspace-label">{t('initialStage')}</div><nav aria-label={t('navigation')}>{nav.map(item => <button key={item.section} className={section === item.section ? 'active' : ''} onClick={() => navigate(item.section)} aria-current={section === item.section ? 'page' : undefined}><Icon name={item.icon}/><span>{t(item.section)}</span>{item.section === 'jobs' && <em>{data.jobs.filter(job => job.status !== 'closed').length}</em>}</button>)}</nav><div className="sidebar-bottom"><div className="prototype-card"><Icon name="shield"/><strong>{t('demo')}</strong><p>{t('noVehicleCommands')}</p></div><button className="reset-button" onClick={() => openModal({ kind: 'reset' })}>{t('reset')}</button><button className="account account-link" onClick={onExit}><div className="avatar">D</div><div><strong>{t('account')}</strong><small>{t('accountLinkHint')}</small></div></button></div></aside>
    <div className="main-shell"><header className="topbar"><button type="button" className="button secondary small" onClick={onExit}>{locale === 'ar' ? 'العودة إلى الورشة' : locale === 'fr' ? 'Retour au garage' : 'Return to garage'}</button><div className="breadcrumb"><span>DAKZO</span><span>/</span><strong>{t(section)}</strong></div><div className="topbar-actions">{section !== 'account' && <button className={`connection-toggle ${offline ? 'offline' : ''}`} onClick={() => setOffline(value => !value)} aria-pressed={offline}><Icon name="signal"/><span>{t(offline ? 'offlineOn' : 'offlineDemo')}</span></button>}<label className="language-control"><span className="sr-only">{t('language')}</span><select aria-label={t('language')} value={locale} onChange={event => setLocale(event.target.value as Locale)}><option value="en">EN</option><option value="fr">FR</option><option value="ar">العربية</option></select></label><div className="topbar-avatar">D</div></div></header>
      <div className={`demo-bar ${offline && section !== 'account' ? 'offline' : ''}`}><div><span className="demo-dot"/><strong>{t(section === 'account' ? 'accountNotice' : 'demoNotice')}</strong></div><span className="saved-indicator"><Icon name={section === 'account' ? 'shield' : storageAvailable ? 'check' : 'clock'}/>{t(section === 'account' ? 'accountStorageLabel' : storageAvailable ? 'localSaved' : 'memoryOnly')}</span></div>
      {offline && section !== 'account' && <div className="offline-banner"><Icon name="signal"/>{t('noCloud')}</div>}
      <main><div className="page-heading"><div><span className="eyebrow muted">{t('workspace')}</span><h1>{t(section === 'dashboard' ? 'workshopOverview' : section)}</h1><p>{t(subtitles[section])}</p></div>{section === 'account' ? <button className="button secondary" onClick={() => navigate('dashboard')}>{t('backToWorkshop')}</button> : <button className="button primary" onClick={() => openModal({ kind: 'job' })}><Icon name="plus"/>{t('newJob')}</button>}</div>
        {!['dashboard', 'diagnostics', 'coding', 'account'].includes(section) && <div className="search-control"><Icon name="search"/><input aria-label={t('search')} placeholder={t('search')} value={query} onChange={event => setQuery(event.target.value)}/>{query && <button className="icon-button" aria-label={t('close')} onClick={() => setQuery('')}><Icon name="close"/></button>}</div>}
        {screens[section]()}
        <footer className="page-footer"><span>{t('footer')}</span><span>{t(section === 'account' ? 'accountFooter' : 'noCloud')}</span></footer>
      </main>
    </div>
    {notice && <div className={`toast ${notice.error ? 'toast-error' : ''}`} role="status"><Icon name={notice.error ? 'shield' : 'check'}/>{t(notice.key)}<button aria-label={t('close')} onClick={() => setNotice(null)}><Icon name="close"/></button></div>}
    {renderModal()}
  </div>;
}
