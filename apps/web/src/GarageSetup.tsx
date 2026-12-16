import type { Locale, WorkshopSnapshot } from '@dakzo/core';
import { garageSetup } from './garage-setup';
import type { SetupSection } from './garage-setup';

const labels = {
  en: { title: 'Set up this garage', hint: 'Start with a customer, then add their vehicle and open the first job.', complete: 'Complete', pending: 'Pending', customers: 'Add a customer', vehicles: 'Add a vehicle', jobs: 'Open a job' },
  fr: { title: 'Configurer ce garage', hint: 'Ajoutez un client, puis son véhicule et ouvrez le premier ordre de réparation.', complete: 'Terminé', pending: 'En attente', customers: 'Ajouter un client', vehicles: 'Ajouter un véhicule', jobs: 'Ouvrir un ordre de réparation' },
  ar: { title: 'إعداد هذا المرأب', hint: 'أضف عميلاً أولاً، ثم أضف مركبته وافتح أول أمر عمل.', complete: 'مكتمل', pending: 'قيد الانتظار', customers: 'إضافة عميل', vehicles: 'إضافة مركبة', jobs: 'فتح أمر عمل' },
} satisfies Record<Locale, Record<SetupSection | 'title' | 'hint' | 'complete' | 'pending', string>>;

export default function GarageSetup({ snapshot, garageId, locale, busy, onNavigate }: {
  snapshot: WorkshopSnapshot;
  garageId: string;
  locale: Locale;
  busy: boolean;
  onNavigate: (next: SetupSection) => void;
}) {
  const steps = garageSetup(snapshot, garageId);
  if (!steps.length || steps.every(step => step.complete)) return null;
  const copy = labels[locale];
  return <section className="panel" aria-labelledby="garage-setup-title">
    <header className="panel-heading"><h2 id="garage-setup-title">{copy.title}</h2></header>
    <div className="workshop-visits">
      <p>{copy.hint}</p>
      <ol>
        {steps.map(step => <li key={step.section}>
          {step.actionable
            ? <button type="button" className="text-button" disabled={busy} onClick={() => onNavigate(step.section)}>{copy[step.section]}</button>
            : <span>{copy[step.section]}</span>}
          {' '}<span className={step.complete ? 'badge ready' : 'badge neutral'}>{step.complete ? copy.complete : copy.pending}</span>
        </li>)}
      </ol>
    </div>
  </section>;
}
