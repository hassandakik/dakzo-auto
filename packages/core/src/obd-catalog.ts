import type { Locale } from './locale.ts';
import type { ObdLivePid } from './obd-contracts.ts';

export type ObdPidDefinition = {
  pid: ObdLivePid;
  label: Readonly<Record<Locale, string>>;
  unit: string;
  dataBytes: 1 | 2 | 4;
};

/** Small reviewed standard PID set, not manufacturer-enhanced data.
 * SAE J1979 Appendix B: https://www.pgmfi.org/files/sae_j1979_207.pdf
 * ELM manufacturer worked examples: https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf
 * Original Arduino OBD2 implementation cross-check for later temperature PIDs:
 * https://github.com/sandeepmistry/arduino-OBD2/blob/master/src/OBD2.cpp
 */
export const OBD_PID_CATALOG: readonly ObdPidDefinition[] = Object.freeze([
  { pid: '01', label: { en: 'Warning lamp and stored fault count', fr: 'Voyant moteur et nombre de défauts mémorisés', ar: 'لمبة الأعطال وعدد الأعطال المخزنة' }, unit: '', dataBytes: 4 },
  { pid: '04', label: { en: 'Calculated engine load', fr: 'Charge moteur calculée', ar: 'حمل المحرك المحسوب' }, unit: '%', dataBytes: 1 },
  { pid: '05', label: { en: 'Engine coolant temperature', fr: 'Température du liquide de refroidissement', ar: 'درجة حرارة سائل تبريد المحرك' }, unit: '°C', dataBytes: 1 },
  { pid: '0B', label: { en: 'Intake manifold absolute pressure', fr: 'Pression absolue du collecteur d’admission', ar: 'الضغط المطلق في مجمع السحب' }, unit: 'kPa', dataBytes: 1 },
  { pid: '0C', label: { en: 'Engine speed', fr: 'Régime moteur', ar: 'سرعة دوران المحرك' }, unit: 'rpm', dataBytes: 2 },
  { pid: '0D', label: { en: 'Vehicle speed', fr: 'Vitesse du véhicule', ar: 'سرعة المركبة' }, unit: 'km/h', dataBytes: 1 },
  { pid: '0F', label: { en: 'Intake air temperature', fr: 'Température de l’air d’admission', ar: 'درجة حرارة هواء السحب' }, unit: '°C', dataBytes: 1 },
  { pid: '10', label: { en: 'Mass air flow', fr: 'Débit massique d’air', ar: 'معدل تدفق كتلة الهواء' }, unit: 'g/s', dataBytes: 2 },
  { pid: '11', label: { en: 'Throttle position', fr: 'Position du papillon', ar: 'موضع صمام الخانق' }, unit: '%', dataBytes: 1 },
  { pid: '1F', label: { en: 'Time since engine start', fr: 'Durée depuis le démarrage du moteur', ar: 'المدة منذ تشغيل المحرك' }, unit: 's', dataBytes: 2 },
  { pid: '2F', label: { en: 'Fuel level', fr: 'Niveau de carburant', ar: 'مستوى الوقود' }, unit: '%', dataBytes: 1 },
  { pid: '42', label: { en: 'Control module voltage', fr: 'Tension du calculateur', ar: 'جهد وحدة التحكم' }, unit: 'V', dataBytes: 2 },
  { pid: '46', label: { en: 'Ambient air temperature', fr: 'Température de l’air ambiant', ar: 'درجة حرارة الهواء المحيط' }, unit: '°C', dataBytes: 1 },
  { pid: '5C', label: { en: 'Engine oil temperature', fr: 'Température de l’huile moteur', ar: 'درجة حرارة زيت المحرك' }, unit: '°C', dataBytes: 1 },
].map(value => Object.freeze({ ...value, label: Object.freeze(value.label) })) as ObdPidDefinition[]);

export function getObdPidDefinition(pid: ObdLivePid): ObdPidDefinition {
  const definition = OBD_PID_CATALOG.find(value => value.pid === pid);
  if (!definition) throw new RangeError('Unsupported OBD parameter');
  return definition;
}

/** Only data bytes, after service/PID/frame validation. PID 01 is decoded separately. */
export function decodeObdReading(pid: Exclude<ObdLivePid, '01'>, data: readonly number[]): number {
  const definition = getObdPidDefinition(pid);
  if (data.length !== definition.dataBytes || data.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new RangeError('Invalid OBD parameter bytes');
  }
  const a = data[0]!;
  const word = a * 256 + (data[1] ?? 0);
  switch (pid) {
    case '04': case '11': case '2F': return a * 100 / 255;
    case '05': case '0F': case '46': case '5C': return a - 40;
    case '0B': case '0D': return a;
    case '0C': return word / 4;
    case '10': return word / 100;
    case '1F': return word;
    case '42': return word / 1000;
  }
}

export type ObdFaultDefinition = {
  code: string;
  title: string;
  guidance: string;
  sources: readonly string[];
};

const elmSource = 'https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf';
const fordSource = 'https://www.fordservicecontent.com/Ford_Content/catalog/motorcraft/OBD_Operation_Summary_to_Gasoline_MY_2024_2025.pdf';

// Original short paraphrases of standard-code meanings, not a copied DTC database.
// Ford's primary OBD operation summary: catalyst p2, misfire p9, fuel monitor p96.
const faultTitles: Readonly<Record<string, { title: Record<Locale, string>; source: string }>> = {
  P0133: { title: { en: 'Slow oxygen-sensor circuit response', fr: 'Réponse lente du circuit de sonde à oxygène', ar: 'استجابة بطيئة لدائرة حساس الأكسجين' }, source: elmSource },
  P0171: { title: { en: 'Fuel mixture reported lean on bank 1', fr: 'Mélange signalé trop pauvre sur le banc 1', ar: 'خليط وقود فقير مسجل في صف الأسطوانات 1' }, source: fordSource },
  P0300: { title: { en: 'Random or multiple-cylinder misfire reported', fr: 'Ratés de combustion aléatoires ou sur plusieurs cylindres', ar: 'اختلال احتراق عشوائي أو في عدة أسطوانات' }, source: fordSource },
  P0420: { title: { en: 'Catalyst efficiency reported low on bank 1', fr: 'Efficacité du catalyseur signalée faible sur le banc 1', ar: 'كفاءة منخفضة للمحول الحفاز مسجلة في صف الأسطوانات 1' }, source: fordSource },
};
const guidance: Readonly<Record<Locale, string>> = {
  en: 'This is the ECU’s reported condition. Review related faults, measurements and vehicle service information before identifying a failed part.',
  fr: 'Il s’agit de la condition signalée par le calculateur. Examiner les défauts associés, les mesures et la documentation du véhicule avant de conclure à une pièce défectueuse.',
  ar: 'هذه هي الحالة التي أبلغت عنها وحدة التحكم. راجع الأعطال المرتبطة والقياسات ومعلومات صيانة المركبة قبل تحديد قطعة تالفة.',
};

export function getObdFaultDefinition(code: string, locale: Locale = 'en'): ObdFaultDefinition | null {
  if (locale !== 'en' && locale !== 'fr' && locale !== 'ar') throw new RangeError('Unsupported locale');
  const entry = Object.hasOwn(faultTitles, code) ? faultTitles[code] : undefined;
  return entry ? { code, title: entry.title[locale], guidance: guidance[locale], sources: [entry.source] } : null;
}
