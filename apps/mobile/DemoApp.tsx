import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  SimulationAdapter,
  formatUsd,
  localeDirection,
  type DiagnosticScan,
  type Locale,
} from '@dakzo/core';

type Screen = 'home' | 'vehicles' | 'diagnostics' | 'jobs';
type JobStage = 'queued' | 'inProgress' | 'ready';

type Copy = {
  home: string;
  vehicles: string;
  diagnostics: string;
  jobs: string;
  language: string;
  preview: string;
  demoNotice: string;
  garageTitle: string;
  garageSubtitle: string;
  activeJobs: string;
  appointments: string;
  outstanding: string;
  nextAppointment: string;
  demoCustomerA: string;
  demoCustomerB: string;
  diagnosticReview: string;
  openJob: string;
  recentJobs: string;
  viewAll: string;
  demoGarage: string;
  garageNote: string;
  vehicleTitle: string;
  vehicleSubtitle: string;
  sampleVehicle: string;
  noVin: string;
  viewWorkflow: string;
  diagnosticTitle: string;
  diagnosticSubtitle: string;
  noHardware: string;
  simulationLabel: string;
  runSimulation: string;
  running: string;
  emptyScan: string;
  emptyScanNote: string;
  sampleResult: string;
  capturedAt: string;
  scanScope: string;
  standardDemo: string;
  findings: string;
  fictionalFinding: string;
  stored: string;
  readings: string;
  engineSpeed: string;
  coolantTemperature: string;
  coding: string;
  codingNote: string;
  notEnabled: string;
  scanError: string;
  jobTitle: string;
  jobSubtitle: string;
  queued: string;
  inProgress: string;
  ready: string;
  sampleComplaint: string;
  sampleService: string;
  advanceJob: string;
  restartJob: string;
  sessionOnly: string;
};

const copy: Record<Locale, Copy> = {
  en: {
    home: 'Home',
    vehicles: 'Vehicles',
    diagnostics: 'Diagnose',
    jobs: 'Jobs',
    language: 'Language',
    preview: 'Mobile preview',
    demoNotice: 'Demo data · no vehicle connected',
    garageTitle: 'Your garage, in focus',
    garageSubtitle: 'Keep the next job and its vehicle within reach.',
    activeJobs: 'Active jobs',
    appointments: 'Appointments',
    outstanding: 'Outstanding',
    nextAppointment: 'Next sample appointment',
    demoCustomerA: 'Sample customer A',
    demoCustomerB: 'Sample customer B',
    diagnosticReview: 'Diagnostic review',
    openJob: 'Open job',
    recentJobs: 'Sample jobs',
    viewAll: 'View all',
    demoGarage: 'Explore the workflow',
    garageNote: 'These fictional records let you review the mobile design before connecting an adapter.',
    vehicleTitle: 'A history for every vehicle',
    vehicleSubtitle: 'Sample profiles show how vehicles and jobs fit together.',
    sampleVehicle: 'Sample vehicle',
    noVin: 'No real VIN stored',
    viewWorkflow: 'View job workflow',
    diagnosticTitle: 'Diagnostic workspace',
    diagnosticSubtitle: 'Explore a simulated scan from the shared diagnostic adapter.',
    noHardware: 'Hardware connection has not been implemented.',
    simulationLabel: 'Simulation',
    runSimulation: 'Run simulated scan',
    running: 'Running simulation',
    emptyScan: 'Ready for a demonstration',
    emptyScanNote: 'The scan creates fictional findings and readings. It does not connect to or change a vehicle.',
    sampleResult: 'Simulated scan complete',
    capturedAt: 'Recorded',
    scanScope: 'Scan scope',
    standardDemo: 'Standard diagnostic demonstration',
    findings: 'Sample findings',
    fictionalFinding: 'Fictional finding for interface testing',
    stored: 'Stored example',
    readings: 'Sample readings',
    engineSpeed: 'Engine speed',
    coolantTemperature: 'Coolant temperature',
    coding: 'Vehicle coding',
    codingNote: 'Functions will be available after their vehicle, module and interface support has been verified.',
    notEnabled: 'Not enabled in this starter',
    scanError: 'The simulation could not finish. Try again.',
    jobTitle: 'Every job, one clear record',
    jobSubtitle: 'Review the sample work and try changing its stage.',
    queued: 'Queued',
    inProgress: 'In progress',
    ready: 'Ready',
    sampleComplaint: 'Sample request for a vehicle inspection',
    sampleService: 'Example diagnostic service',
    advanceJob: 'Advance sample job',
    restartJob: 'Reset sample job',
    sessionOnly: 'Preview changes stay in this session. Accounts, storage and synchronization are still to be implemented.',
  },
  fr: {
    home: 'Accueil',
    vehicles: 'Véhicules',
    diagnostics: 'Diagnostic',
    jobs: 'Travaux',
    language: 'Langue',
    preview: 'Aperçu mobile',
    demoNotice: 'Données de démonstration · aucun véhicule connecté',
    garageTitle: 'Votre atelier, en un regard',
    garageSubtitle: 'Gardez le prochain travail et son véhicule à portée de main.',
    activeJobs: 'Travaux actifs',
    appointments: 'Rendez-vous',
    outstanding: 'Solde restant',
    nextAppointment: 'Prochain rendez-vous fictif',
    demoCustomerA: 'Client fictif A',
    demoCustomerB: 'Client fictif B',
    diagnosticReview: 'Contrôle de diagnostic',
    openJob: 'Ouvrir le travail',
    recentJobs: 'Travaux fictifs',
    viewAll: 'Tout voir',
    demoGarage: 'Explorer le parcours',
    garageNote: 'Ces dossiers fictifs permettent de découvrir l’application mobile avant de connecter un adaptateur.',
    vehicleTitle: 'Un historique pour chaque véhicule',
    vehicleSubtitle: 'Les profils fictifs montrent le lien entre véhicules et travaux.',
    sampleVehicle: 'Véhicule fictif',
    noVin: 'Aucun VIN réel enregistré',
    viewWorkflow: 'Voir le parcours du travail',
    diagnosticTitle: 'Espace de diagnostic',
    diagnosticSubtitle: 'Découvrez un contrôle simulé avec l’adaptateur de diagnostic partagé.',
    noHardware: 'La connexion au matériel reste à développer.',
    simulationLabel: 'Simulation',
    runSimulation: 'Lancer un contrôle simulé',
    running: 'Simulation en cours',
    emptyScan: 'Prêt pour une démonstration',
    emptyScanNote: 'Le contrôle génère des résultats et des mesures fictifs. Aucun véhicule n’est connecté ni modifié.',
    sampleResult: 'Contrôle simulé terminé',
    capturedAt: 'Enregistré',
    scanScope: 'Portée du contrôle',
    standardDemo: 'Démonstration de diagnostic standard',
    findings: 'Résultats fictifs',
    fictionalFinding: 'Résultat fictif pour tester l’interface',
    stored: 'Exemple mémorisé',
    readings: 'Mesures fictives',
    engineSpeed: 'Régime moteur',
    coolantTemperature: 'Température du liquide de refroidissement',
    coding: 'Codage du véhicule',
    codingNote: 'Les fonctions seront disponibles après vérification du véhicule, du calculateur et de l’interface.',
    notEnabled: 'Non activé dans cette version initiale',
    scanError: 'La simulation n’a pas pu se terminer. Réessayez.',
    jobTitle: 'Un dossier clair pour chaque travail',
    jobSubtitle: 'Consultez les exemples et essayez de changer leur étape.',
    queued: 'En attente',
    inProgress: 'En cours',
    ready: 'Prêt',
    sampleComplaint: 'Exemple de demande d’inspection du véhicule',
    sampleService: 'Exemple de service de diagnostic',
    advanceJob: 'Avancer le travail fictif',
    restartJob: 'Réinitialiser le travail fictif',
    sessionOnly: 'Les modifications restent dans cette session. Les comptes, le stockage et la synchronisation restent à développer.',
  },
  ar: {
    home: 'الرئيسية',
    vehicles: 'المركبات',
    diagnostics: 'الفحص',
    jobs: 'الأعمال',
    language: 'اللغة',
    preview: 'معاينة التطبيق',
    demoNotice: 'بيانات تجريبية · لا توجد مركبة متصلة',
    garageTitle: 'ورشـتك أمامك بوضوح',
    garageSubtitle: 'تابع العمل القادم والمركبة المرتبطة به بسهولة.',
    activeJobs: 'الأعمال الحالية',
    appointments: 'المواعيد',
    outstanding: 'الرصيد المتبقي',
    nextAppointment: 'الموعد التجريبي القادم',
    demoCustomerA: 'العميل التجريبي أ',
    demoCustomerB: 'العميل التجريبي ب',
    diagnosticReview: 'مراجعة الفحص',
    openJob: 'فتح العمل',
    recentJobs: 'أعمال تجريبية',
    viewAll: 'عرض الكل',
    demoGarage: 'استكشف سير العمل',
    garageNote: 'تتيح لك هذه السجلات الوهمية معاينة تصميم التطبيق قبل توصيل جهاز الفحص.',
    vehicleTitle: 'سجل لكل مركبة',
    vehicleSubtitle: 'توضح الملفات التجريبية العلاقة بين المركبات والأعمال.',
    sampleVehicle: 'مركبة تجريبية',
    noVin: 'لا يوجد رقم هيكل حقيقي محفوظ',
    viewWorkflow: 'عرض سير العمل',
    diagnosticTitle: 'مساحة الفحص',
    diagnosticSubtitle: 'استكشف فحصًا تجريبيًا باستخدام محاكي الاتصال المشترك.',
    noHardware: 'لم يتم تطوير الاتصال بجهاز الفحص بعد.',
    simulationLabel: 'محاكاة',
    runSimulation: 'تشغيل فحص تجريبي',
    running: 'المحاكاة قيد التشغيل',
    emptyScan: 'جاهز للتجربة',
    emptyScanNote: 'ينشئ الفحص نتائج وقراءات وهمية. لا يتصل بأي مركبة ولا يغيّر إعداداتها.',
    sampleResult: 'اكتمل الفحص التجريبي',
    capturedAt: 'وقت التسجيل',
    scanScope: 'نطاق الفحص',
    standardDemo: 'عرض تجريبي للفحص القياسي',
    findings: 'نتائج تجريبية',
    fictionalFinding: 'نتيجة وهمية لاختبار الواجهة',
    stored: 'مثال محفوظ',
    readings: 'قراءات تجريبية',
    engineSpeed: 'سرعة دوران المحرك',
    coolantTemperature: 'حرارة سائل التبريد',
    coding: 'ترميز المركبة',
    codingNote: 'ستتوفر الوظائف بعد التحقق من دعم المركبة ووحدة التحكم وواجهة الاتصال.',
    notEnabled: 'غير مفعّل في هذه النسخة الأولية',
    scanError: 'تعذّر إكمال المحاكاة. حاول مرة أخرى.',
    jobTitle: 'سجل واضح لكل عمل',
    jobSubtitle: 'راجع الأعمال التجريبية وجرّب تغيير مرحلتها.',
    queued: 'في الانتظار',
    inProgress: 'قيد التنفيذ',
    ready: 'جاهز',
    sampleComplaint: 'طلب تجريبي لفحص المركبة',
    sampleService: 'مثال على خدمة فحص',
    advanceJob: 'تقديم مرحلة العمل التجريبي',
    restartJob: 'إعادة العمل التجريبي للبداية',
    sessionOnly: 'تبقى التغييرات ضمن هذه الجلسة. الحسابات والتخزين والمزامنة لم تُطوّر بعد.',
  },
};

const localeTags: Record<Locale, string> = { en: 'en-US', ar: 'ar-LB', fr: 'fr-FR' };
const languages: { locale: Locale; label: string }[] = [
  { locale: 'en', label: 'EN' },
  { locale: 'ar', label: 'العربية' },
  { locale: 'fr', label: 'FR' },
];
const screens: Screen[] = ['home', 'vehicles', 'diagnostics', 'jobs'];
const sampleJobs = [
  { id: 'DEMO-001', vehicle: 'Mercedes-Benz A220', modelYear: 2019, customer: 'demoCustomerA' as const, totalCents: 4500 },
  { id: 'DEMO-002', vehicle: 'Volkswagen Golf', modelYear: 2020, customer: 'demoCustomerB' as const, totalCents: 3000 },
];

export default function DemoApp() {
  const [locale, setLocale] = useState<Locale>('en');
  const [screen, setScreen] = useState<Screen>('home');
  const [selectedJob, setSelectedJob] = useState<string>('DEMO-001');
  const [jobStages, setJobStages] = useState<Record<string, JobStage>>({
    'DEMO-001': 'inProgress',
    'DEMO-002': 'queued',
  });
  const [scan, setScan] = useState<DiagnosticScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const [adapter] = useState(() => new SimulationAdapter());
  const scanInProgress = useRef(false);
  const t = copy[locale];
  const rtl = localeDirection(locale) === 'rtl';
  const textDirection = { writingDirection: rtl ? 'rtl' as const : 'ltr' as const, textAlign: rtl ? 'right' as const : 'left' as const };
  const rowDirection = { flexDirection: rtl ? 'row-reverse' as const : 'row' as const };

  async function runSimulation() {
    if (scanInProgress.current) return;
    scanInProgress.current = true;
    setScreen('diagnostics');
    setBusy(true);
    setScanFailed(false);
    try {
      await adapter.connect();
      setScan(await adapter.scan());
    } catch {
      setScanFailed(true);
    } finally {
      await adapter.disconnect();
      scanInProgress.current = false;
      setBusy(false);
    }
  }

  function openJob(id: string) {
    setSelectedJob(id);
    setScreen('jobs');
  }

  function advanceJob(id: string) {
    setJobStages(current => {
      const stage = current[id] ?? 'queued';
      return { ...current, [id]: stage === 'queued' ? 'inProgress' : stage === 'inProgress' ? 'ready' : 'queued' };
    });
  }

  function sectionTitle(title: string, subtitle: string) {
    return (
      <View style={styles.sectionHeading}>
        <Text accessibilityRole="header" style={[styles.title, textDirection]}>{title}</Text>
        <Text style={[styles.body, textDirection]}>{subtitle}</Text>
      </View>
    );
  }

  function action(label: string, onPress: () => void, secondary = false, disabled = false) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.button, secondary && styles.secondaryButton, disabled && styles.disabled, pressed && styles.pressed]}
      >
        <Text style={[styles.buttonLabel, secondary && styles.secondaryButtonLabel]}>{label}</Text>
      </Pressable>
    );
  }

  function jobCard(job: typeof sampleJobs[number], showAction = true) {
    const stage = jobStages[job.id] ?? 'queued';
    return (
      <View key={job.id} style={[styles.card, screen === 'jobs' && selectedJob === job.id && styles.selectedCard]}>
        <View style={[styles.spread, rowDirection]}>
          <Text style={styles.identifier}>{job.id}</Text>
          <View style={[styles.badge, stage === 'ready' && styles.readyBadge]}>
            <Text style={styles.badgeLabel}>{t[stage]}</Text>
          </View>
        </View>
        <Text style={[styles.cardTitle, textDirection]}>{job.vehicle}</Text>
        <Text style={[styles.body, textDirection]}>{t[job.customer]}</Text>
        {screen === 'jobs' && <Text style={[styles.body, textDirection]}>{t.sampleComplaint}</Text>}
        <View style={[styles.spread, styles.line, rowDirection]}>
          <Text style={[styles.smallText, styles.flex, textDirection]}>{t.sampleService}</Text>
          <Text style={styles.amount}>{formatUsd(job.totalCents, locale)}</Text>
        </View>
        {showAction && action(screen === 'jobs' ? stage === 'ready' ? t.restartJob : t.advanceJob : t.openJob, () => screen === 'jobs' ? advanceJob(job.id) : openJob(job.id), true)}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <View style={styles.app}>
        <View style={[styles.header, rowDirection]}>
          <View style={[styles.brand, rowDirection]}>
            <View style={styles.brandMark}><Text style={styles.brandLetter}>D</Text></View>
            <View>
              <Text style={styles.brandName}>DAKZO AUTO</Text>
              <Text style={[styles.smallText, textDirection]}>{t.preview}</Text>
            </View>
          </View>
          <View accessibilityLabel={t.language} style={[styles.languagePicker, rowDirection]}>
            {languages.map(language => (
              <Pressable
                key={language.locale}
                accessibilityRole="button"
                accessibilityLabel={`${t.language} ${language.label}`}
                accessibilityState={{ selected: locale === language.locale }}
                onPress={() => setLocale(language.locale)}
                style={[styles.languageButton, locale === language.locale && styles.languageActive]}
              >
                <Text style={[styles.languageLabel, locale === language.locale && styles.languageSelected]}>{language.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View accessibilityRole="text" style={styles.demoNotice}>
          <Text style={styles.demoNoticeText}>{t.demoNotice}</Text>
        </View>

        <ScrollView key={screen} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {screen === 'home' && (
            <>
              {sectionTitle(t.garageTitle, t.garageSubtitle)}
              <View style={[styles.metrics, rowDirection]}>
                <View style={styles.metric}><Text style={styles.metricValue}>{sampleJobs.filter(job => jobStages[job.id] !== 'ready').length}</Text><Text style={styles.metricLabel}>{t.activeJobs}</Text></View>
                <View style={styles.metric}><Text style={styles.metricValue}>1</Text><Text style={styles.metricLabel}>{t.appointments}</Text></View>
                <View style={styles.metric}><Text style={[styles.metricValue, styles.moneyMetric]}>{formatUsd(4500, locale)}</Text><Text style={styles.metricLabel}>{t.outstanding}</Text></View>
              </View>
              <View style={[styles.card, styles.appointmentCard]}>
                <Text style={[styles.eyebrow, textDirection]}>{t.nextAppointment}</Text>
                <View style={[styles.spread, rowDirection]}>
                  <View style={styles.flex}>
                    <Text style={[styles.cardTitle, textDirection]}>{t.demoCustomerA}</Text>
                    <Text style={[styles.body, textDirection]}>Mercedes-Benz A220</Text>
                    <Text style={[styles.smallText, textDirection]}>{t.diagnosticReview}</Text>
                  </View>
                  <Text style={styles.appointmentTime}>09:00</Text>
                </View>
                {action(t.openJob, () => openJob('DEMO-001'))}
              </View>
              <View style={[styles.spread, rowDirection]}>
                <Text accessibilityRole="header" style={[styles.sectionTitle, textDirection]}>{t.recentJobs}</Text>
                <Pressable accessibilityRole="button" onPress={() => setScreen('jobs')} style={styles.textButton}><Text style={styles.textButtonLabel}>{t.viewAll}</Text></Pressable>
              </View>
              {jobCard(sampleJobs[0]!)}
              <View style={styles.card}>
                <Text style={[styles.cardTitle, textDirection]}>{t.demoGarage}</Text>
                <Text style={[styles.body, textDirection]}>{t.garageNote}</Text>
                {action(busy ? t.running : t.runSimulation, () => void runSimulation(), false, busy)}
              </View>
            </>
          )}

          {screen === 'vehicles' && (
            <>
              {sectionTitle(t.vehicleTitle, t.vehicleSubtitle)}
              {sampleJobs.map(job => (
                <View key={job.id} style={styles.card}>
                  <View style={[styles.spread, rowDirection]}><Text style={[styles.eyebrow, textDirection]}>{t.sampleVehicle}</Text><Text style={styles.year}>{job.modelYear}</Text></View>
                  <Text style={[styles.cardTitle, textDirection]}>{job.vehicle}</Text>
                  <Text style={[styles.body, textDirection]}>{t[job.customer]}</Text>
                  <Text style={[styles.smallText, textDirection]}>{t.noVin}</Text>
                  {action(t.viewWorkflow, () => openJob(job.id), true)}
                </View>
              ))}
            </>
          )}

          {screen === 'diagnostics' && (
            <>
              {sectionTitle(t.diagnosticTitle, t.diagnosticSubtitle)}
              <View style={styles.card}>
                <View style={[styles.spread, rowDirection]}><Text style={[styles.cardTitle, textDirection]}>{t.simulationLabel}</Text><View style={styles.simulationDot} /></View>
                <Text style={[styles.body, textDirection]}>{t.noHardware}</Text>
                {action(busy ? t.running : t.runSimulation, () => void runSimulation(), false, busy)}
                {busy && <ActivityIndicator color="#0F766E" accessibilityLabel={t.running} />}
                {scanFailed && <Text accessibilityRole="alert" style={[styles.error, textDirection]}>{t.scanError}</Text>}
              </View>
              {!scan && (
                <View style={[styles.card, styles.emptyCard]}>
                  <Text style={[styles.cardTitle, textDirection]}>{t.emptyScan}</Text>
                  <Text style={[styles.body, textDirection]}>{t.emptyScanNote}</Text>
                </View>
              )}
              {scan && (
                <>
                  <View style={styles.card}>
                    <Text accessibilityRole="header" style={[styles.sectionTitle, textDirection]}>{t.sampleResult}</Text>
                    <Text style={[styles.body, textDirection]}>{t.emptyScanNote}</Text>
                    <Text style={[styles.smallText, textDirection]}>{t.capturedAt} · {new Date(scan.capturedAt).toLocaleTimeString(localeTags[locale])}</Text>
                    <Text style={[styles.smallText, textDirection]}>{t.scanScope} · {t.standardDemo}</Text>
                  </View>
                  <Text accessibilityRole="header" style={[styles.sectionTitle, textDirection]}>{t.findings}</Text>
                  {scan.faults.map(fault => (
                    <View key={fault.code} style={styles.card}>
                      <View style={[styles.spread, rowDirection]}><Text style={styles.identifier}>{fault.code}</Text><Text style={styles.smallText}>{t.stored}</Text></View>
                      <Text style={[styles.body, textDirection]}>{t.fictionalFinding}</Text>
                    </View>
                  ))}
                  <Text accessibilityRole="header" style={[styles.sectionTitle, textDirection]}>{t.readings}</Text>
                  <View style={styles.card}>
                    {scan.readings.map(reading => (
                      <View key={reading.id} style={[styles.spread, styles.reading, rowDirection]}>
                        <Text style={[styles.body, styles.flex, textDirection]}>{reading.id === 'engine-speed' ? t.engineSpeed : reading.id === 'coolant-temperature' ? t.coolantTemperature : reading.id}</Text>
                        <Text style={styles.readingValue}>{reading.value.toLocaleString(localeTags[locale])} <Text style={styles.smallText}>{reading.unit}</Text></Text>
                      </View>
                    ))}
                  </View>
                </>
              )}
              <View style={styles.card}>
                <Text style={[styles.cardTitle, textDirection]}>{t.coding}</Text>
                <Text style={[styles.body, textDirection]}>{t.codingNote}</Text>
                <View style={styles.inactiveNotice}><Text style={[styles.smallText, textDirection]}>{t.notEnabled}</Text></View>
              </View>
            </>
          )}

          {screen === 'jobs' && (
            <>
              {sectionTitle(t.jobTitle, t.jobSubtitle)}
              {sampleJobs.map(job => jobCard(job))}
            </>
          )}

          <Text style={[styles.sessionNote, textDirection]}>{t.sessionOnly}</Text>
        </ScrollView>

        <View style={[styles.navigation, rowDirection]}>
          {screens.map(item => (
            <Pressable
              key={item}
              accessibilityRole="tab"
              accessibilityState={{ selected: screen === item }}
              onPress={() => setScreen(item)}
              style={({ pressed }) => [styles.navButton, screen === item && styles.navSelected, pressed && styles.pressed]}
            >
              <View style={[styles.navIndicator, screen === item && styles.navIndicatorActive]} />
              <Text style={[styles.navLabel, screen === item && styles.navLabelActive]}>{t[item]}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F5F7FA', paddingTop: Platform.OS === 'android' ? NativeStatusBar.currentHeight ?? 0 : 0 },
  app: { flex: 1, width: '100%', maxWidth: 840, alignSelf: 'center' },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 16, alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  brand: { alignItems: 'center', gap: 10 },
  brandMark: { width: 38, height: 42, borderRadius: 12, backgroundColor: '#0F766E', alignItems: 'center', justifyContent: 'center' },
  brandLetter: { fontSize: 25, fontWeight: '800', color: '#FFFFFF' },
  brandName: { fontSize: 16, letterSpacing: 1.2, fontWeight: '800', color: '#17273A', writingDirection: 'ltr' },
  languagePicker: { gap: 3, backgroundColor: '#E9EDF2', padding: 3, borderRadius: 13 },
  languageButton: { minWidth: 44, minHeight: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 9 },
  languageActive: { backgroundColor: '#FFFFFF' },
  languageLabel: { color: '#526278', fontWeight: '600', fontSize: 13 },
  languageSelected: { color: '#0F766E' },
  demoNotice: { backgroundColor: '#FFF4D8', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#F0DCA7', paddingVertical: 10, paddingHorizontal: 20 },
  demoNoticeText: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: '#765515', textAlign: 'center' },
  content: { padding: 20, gap: 16, paddingBottom: 28 },
  sectionHeading: { gap: 8, marginTop: 5, marginBottom: 5 },
  title: { fontSize: 27, lineHeight: 35, fontWeight: '700', color: '#17273A' },
  body: { color: '#526278', fontSize: 14, lineHeight: 22 },
  smallText: { color: '#64748B', fontSize: 12, lineHeight: 18 },
  metrics: { gap: 8 },
  metric: { flex: 1, paddingVertical: 18, paddingHorizontal: 5, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5EAF0', borderRadius: 16, gap: 7, alignItems: 'center' },
  metricValue: { color: '#17273A', fontSize: 23, fontWeight: '700' },
  moneyMetric: { fontSize: 17 },
  metricLabel: { color: '#64748B', fontSize: 11, textAlign: 'center', lineHeight: 17 },
  card: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E7EE', borderRadius: 18, padding: 18, gap: 12 },
  selectedCard: { borderColor: '#62B8AE' },
  appointmentCard: { borderColor: '#BEDFD9', backgroundColor: '#F4FBF9' },
  eyebrow: { color: '#0F766E', fontSize: 11, fontWeight: '700', letterSpacing: 0.4 },
  cardTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#17273A' },
  spread: { justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  flex: { flex: 1 },
  appointmentTime: { color: '#0F766E', fontSize: 27, fontWeight: '700', writingDirection: 'ltr' },
  button: { backgroundColor: '#0F766E', borderRadius: 12, minHeight: 48, paddingHorizontal: 14, paddingVertical: 13, alignItems: 'center', justifyContent: 'center' },
  buttonLabel: { fontSize: 14, lineHeight: 21, fontWeight: '600', color: '#FFFFFF', textAlign: 'center' },
  secondaryButton: { backgroundColor: '#F0F6F5', borderWidth: 1, borderColor: '#D7E7E4' },
  secondaryButtonLabel: { color: '#0F766E' },
  disabled: { opacity: 0.6 },
  pressed: { opacity: 0.75 },
  sectionTitle: { fontSize: 18, lineHeight: 26, color: '#17273A', fontWeight: '700' },
  textButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  textButtonLabel: { color: '#0F766E', fontSize: 13, fontWeight: '600' },
  identifier: { color: '#526278', fontSize: 12, letterSpacing: 0.5, fontWeight: '600', writingDirection: 'ltr' },
  badge: { paddingVertical: 5, paddingHorizontal: 10, borderRadius: 30, backgroundColor: '#EEF2F7' },
  readyBadge: { backgroundColor: '#DCF4E9' },
  badgeLabel: { color: '#34495E', fontSize: 11, fontWeight: '600' },
  line: { borderTopWidth: 1, borderColor: '#EDF0F4', paddingTop: 12 },
  amount: { color: '#17273A', fontSize: 16, fontWeight: '700' },
  year: { color: '#526278', fontSize: 14, fontWeight: '600', writingDirection: 'ltr' },
  simulationDot: { width: 9, height: 9, borderRadius: 10, backgroundColor: '#D99728' },
  emptyCard: { backgroundColor: '#F8FAFC', borderStyle: 'dashed' },
  reading: { paddingVertical: 5 },
  readingValue: { color: '#17273A', fontSize: 20, fontWeight: '600', writingDirection: 'ltr' },
  inactiveNotice: { borderRadius: 9, backgroundColor: '#F1F4F8', padding: 12 },
  error: { color: '#A12C31', fontSize: 13, lineHeight: 20 },
  sessionNote: { color: '#64748B', fontSize: 11, lineHeight: 18, marginTop: 4 },
  navigation: { paddingTop: 7, paddingBottom: 10, paddingHorizontal: 10, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#DFE6EE', gap: 4 },
  navButton: { flex: 1, minHeight: 60, alignItems: 'center', justifyContent: 'center', borderRadius: 11, paddingVertical: 8, paddingHorizontal: 3, gap: 7 },
  navSelected: { backgroundColor: '#EAF5F2' },
  navIndicator: { width: 17, height: 3, borderRadius: 3, backgroundColor: 'transparent' },
  navIndicatorActive: { backgroundColor: '#0F766E' },
  navLabel: { fontSize: 11, lineHeight: 17, color: '#64748B', textAlign: 'center', fontWeight: '600' },
  navLabelActive: { color: '#0F766E' },
});
