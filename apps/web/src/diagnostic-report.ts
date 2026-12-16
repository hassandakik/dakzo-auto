import type { DiagnosticSession, Locale } from '@dakzo/core';
import { decodeObdQuery, diagnosticDate, diagnosticDisplayText, diagnosticFaultGroups, diagnosticIssueKey, diagnosticNumber, diagnosticOutcomeKey, diagnosticProtocolText, diagnosticText, diagnosticVehicleLabel, getObdPidDefinition, summarizeObdCapture } from '@dakzo/core';

export const reportLabels = {
  en: { save: 'Download report', error: 'The report could not be downloaded. Refresh and try again.' },
  fr: { save: 'Télécharger le rapport', error: 'Impossible de télécharger le rapport. Actualisez et réessayez.' },
  ar: { save: 'تنزيل التقرير', error: 'تعذر تنزيل التقرير. حدّث الصفحة وحاول مجددًا.' },
} as const;

/** Text only: omit VIN, raw frames, account IDs, customer details and author identity. */
export function diagnosticReport(session: DiagnosticSession, locale: Locale): string {
  const capture = session.capture;
  const summary = summarizeObdCapture(capture);
  const t = (key: Parameters<typeof diagnosticText>[1]) => diagnosticText(locale, key);
  const reading = (r: typeof summary.ecus[number]['readings'][number]) =>
    `${getObdPidDefinition(r.pid).label[locale]}: ${diagnosticNumber(r.value, locale)} ${r.unit}`;
  const lines = [
    `DAKZO Auto | ${t('result')}`, diagnosticDisplayText(diagnosticVehicleLabel(capture.vehicle)),
    `${t('startedAt')}: ${diagnosticDate(capture.startedAt, locale)}`,
    `${t('endedAt')}: ${diagnosticDate(capture.endedAt, locale)}`,
    `${t('protocol')}: ${diagnosticProtocolText(locale, capture.protocol)}`,
    t(diagnosticOutcomeKey(capture.outcome)), t('observationHelp'),
  ];
  if (capture.source === 'fixture') lines.push(t('fixture'), t('fixtureHelp'));
  if (capture.issue) lines.push(t(diagnosticIssueKey(capture.issue)));
  if (!summary.ecus.length) lines.push(t('noEcus'));
  for (const ecu of summary.ecus) {
    lines.push('', `${t('ecu')} ${ecu.ecuId}`);
    for (const group of diagnosticFaultGroups(capture, ecu.ecuId, decodeObdQuery)) {
      lines.push(`${t(group.status)}: ${group.state !== 'reported' ? t(group.state) : group.codes.join(', ') || t('noCodes')}`);
    }
    lines.push(t('readings'), ...(ecu.readings.length ? ecu.readings.map(reading) : [t('noReadings')]));
    const frame = ecu.freezeFrame;
    lines.push(t('freeze'), ...(frame.status === 'available'
      ? [`${t('freezeTrigger')}: ${frame.triggerCode}`, ...(frame.readings.length ? frame.readings.map(reading) : [t('noFreezeReadings')])]
      : [t(frame.status === 'none' ? 'freezeNone' : frame.status === 'not_requested' ? 'freezeNotRequested' : 'freezeUnavailable')]));
  }
  return lines.join('\n') + '\n';
}

export function compareDiagnostics(before: DiagnosticSession, after: DiagnosticSession) {
  const left = before.capture, right = after.capture;
  if (before.garageId !== after.garageId || before.vehicleId !== after.vehicleId
    || left.source !== right.source || !left.protocol || left.protocol !== right.protocol
    || Date.parse(left.startedAt) >= Date.parse(right.startedAt)) return null;
  const ecus = new Set([...summarizeObdCapture(left).ecus, ...summarizeObdCapture(right).ecus].map(ecu => ecu.ecuId));
  const changes: { ecuId: string; status: ReturnType<typeof diagnosticFaultGroups>[number]['status']; before: string[]; after: string[] }[] = [];
  let comparable = 0, unavailable = 0;
  for (const ecuId of ecus) {
    const previous = diagnosticFaultGroups(left, ecuId, decodeObdQuery);
    const current = diagnosticFaultGroups(right, ecuId, decodeObdQuery);
    for (const group of previous) {
      const next = current.find(item => item.status === group.status);
      if (group.state !== 'reported' || next?.state !== 'reported') { unavailable++; continue; }
      comparable++;
      const a = [...group.codes].sort(), b = [...next.codes].sort();
      if (a.join(',') !== b.join(',')) changes.push({ ecuId, status: group.status, before: a, after: b });
    }
  }
  return comparable ? { changes, unavailable } : null;
}
