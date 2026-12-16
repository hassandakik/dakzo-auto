import { useEffect, useState } from 'react';
import type { DiagnosticSession, Locale } from '@dakzo/core';
import { diagnosticDate, diagnosticText } from '@dakzo/core';
import { compareDiagnostics } from './diagnostic-report';
import type { DiagnosticsApi } from './diagnostics-client';

const labels = {
  en: { title: 'Compare with an earlier scan', blank: 'Choose a scan', before: 'Earlier', after: 'Current', unavailable: 'Comparable results are unavailable.', unchanged: 'No changes in comparable fault-code groups.', failed: 'Could not load comparison.' },
  fr: { title: 'Comparer avec un relevé antérieur', blank: 'Choisir un relevé', before: 'Antérieur', after: 'Actuel', unavailable: 'Aucun résultat comparable.', unchanged: 'Aucun changement des groupes de codes comparables.', failed: 'Impossible de charger la comparaison.' },
  ar: { title: 'مقارنة بفحص سابق', blank: 'اختر فحصًا', before: 'السابق', after: 'الحالي', unavailable: 'لا توجد نتائج قابلة للمقارنة.', unchanged: 'لا تغييرات في مجموعات رموز الأعطال القابلة للمقارنة.', failed: 'تعذر تحميل المقارنة.' },
} as const;

export function DiagnosticComparison({ api, session, sessions, locale }: { api: DiagnosticsApi; session: DiagnosticSession; sessions: DiagnosticSession[]; locale: Locale }) {
  const [selected, setSelected] = useState('');
  const [result, setResult] = useState<{ key: string; value: ReturnType<typeof compareDiagnostics>; failed: boolean } | null>(null);
  const key = session.id + ':' + selected;
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void Promise.all([api.read(session.garageId, selected, controller.signal), api.read(session.garageId, session.id, controller.signal)]).then(([before, after]) => {
      if (!controller.signal.aborted) setResult({ key, value: compareDiagnostics(before, after), failed: false });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, value: null, failed: true });
    });
    return () => controller.abort();
  }, [api, key, selected, session.garageId, session.id]);
  const earlier = sessions.filter(candidate => candidate.vehicleId === session.vehicleId
    && candidate.capture.source === session.capture.source && candidate.capture.protocol === session.capture.protocol
    && Date.parse(candidate.capture.startedAt) < Date.parse(session.capture.startedAt));
  const t = labels[locale];
  if (!earlier.length) return null;
  const visible = result?.key === key ? result : null;
  return <section className="panel diagnostics-intro" data-testid="diagnostics-comparison">
    <label>{t.title} <select value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">{t.blank}</option>
      {earlier.map(item => <option key={item.id} value={item.id}>{diagnosticDate(item.capture.startedAt, locale)}</option>)}
    </select></label>
    {selected && <div aria-live="polite">
      {!visible ? <p>{diagnosticText(locale, 'loading')}</p> : visible.failed ? <p role="alert">{t.failed}</p> : !visible.value ? <p>{t.unavailable}</p> : <>
        {!visible.value.changes.length && <p>{t.unchanged}</p>}
        {visible.value.unavailable > 0 && <p>{t.unavailable}</p>}
        <dl>{visible.value.changes.map(row => <div key={row.ecuId + row.status}>
          <dt><bdi>{row.ecuId}</bdi> · {diagnosticText(locale, row.status)}</dt>
          <dd>{t.before}: <bdi>{row.before.join(', ') || diagnosticText(locale, 'noCodes')}</bdi></dd>
          <dd>{t.after}: <bdi>{row.after.join(', ') || diagnosticText(locale, 'noCodes')}</bdi></dd>
        </div>)}</dl>
      </>}
    </div>}
  </section>;
}
