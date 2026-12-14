import type { Locale } from './locale.ts';
import type { LocalDiagnostic, ObdCapture, ObdCaptureOutcome, ObdDecodedQuery, ObdProtocol, ObdRequest, ObdVehicleSnapshot } from './obd-contracts.ts';

/** UI copy shared by the native capture screen and the read-only workshop viewer. */
const diagnosticMessages = {
  title: ['Diagnostics', 'Diagnostics', 'التشخيص'],
  subtitle: ['Standard emissions observations, saved with the vehicle and job.', 'Observations antipollution standard, enregistrées avec le véhicule et l’intervention.', 'قراءات نظام الانبعاثات القياسية، محفوظة مع السيارة وأمر العمل.'],
  scope: ['Standard emissions · read only', 'Antipollution standard · lecture seule', 'الانبعاثات القياسية · قراءة فقط'],
  scopeHelp: ['This profile reads emissions data reported by responding ECUs. Manufacturer systems, radar and coding need separate vehicle-specific support.', 'Ce profil lit les données antipollution des calculateurs qui répondent. Les systèmes constructeur, le radar et le codage nécessitent une prise en charge propre au véhicule.', 'يقرأ هذا الملف بيانات الانبعاثات من وحدات التحكم المستجيبة. تحتاج أنظمة الشركة والرادار والبرمجة إلى دعم خاص بالسيارة.'],
  vehicle: ['Vehicle', 'Véhicule', 'السيارة'],
  chooseVehicle: ['Choose a vehicle', 'Choisir un véhicule', 'اختر سيارة'],
  noVehicles: ['Add a vehicle to your garage before capturing diagnostics.', 'Ajoutez un véhicule au garage avant de lancer une capture.', 'أضف سيارة إلى الورشة قبل بدء تسجيل التشخيص.'],
  job: ['Linked job', 'Intervention associée', 'أمر العمل المرتبط'],
  noJob: ['No linked job', 'Sans intervention associée', 'بدون أمر عمل مرتبط'],
  protocol: ['CAN protocol', 'Protocole CAN', 'بروتوكول CAN'],
  adapter: ['Reported adapter', 'Adaptateur déclaré', 'المحوّل المبلّغ'],
  firmware: ['Reported firmware', 'Micrologiciel déclaré', 'إصدار البرنامج الثابت المبلّغ'],
  protocolHelp: ['Use the protocol documented for this vehicle. A missing response does not confirm a fault-free vehicle.', 'Utilisez le protocole documenté pour ce véhicule. Une absence de réponse ne confirme pas l’absence de défauts.', 'استخدم البروتوكول الموثّق لهذه السيارة. عدم الاستجابة لا يعني خلوّ السيارة من الأعطال.'],
  can11_500: ['11-bit · 500 kbit/s', '11 bits · 500 kbit/s', '11 بت · 500 كيلوبت/ث'],
  can29_500: ['29-bit · 500 kbit/s', '29 bits · 500 kbit/s', '29 بت · 500 كيلوبت/ث'],
  can11_250: ['11-bit · 250 kbit/s', '11 bits · 250 kbit/s', '11 بت · 250 كيلوبت/ث'],
  can29_250: ['29-bit · 250 kbit/s', '29 bits · 250 kbit/s', '29 بت · 250 كيلوبت/ث'],
  capture: ['Capture emissions data', 'Capturer les données antipollution', 'تسجيل بيانات الانبعاثات'],
  captureHelp: ['Keep the vehicle stationary and the app open during this finite capture. Reopening a result or uploading it never starts another capture.', 'Gardez le véhicule immobile et l’application ouverte pendant cette capture limitée. Ouvrir ou envoyer un résultat ne relance jamais de capture.', 'أبقِ السيارة متوقفة والتطبيق مفتوحًا أثناء التسجيل المحدود. فتح نتيجة أو رفعها لا يبدأ تسجيلًا جديدًا.'],
  cancel: ['Stop capture', 'Arrêter la capture', 'إيقاف التسجيل'],
  capturing: ['Capturing observations…', 'Capture des observations…', 'جارٍ تسجيل القراءات…'],
  progress: ['{count} queries saved', '{count} requêtes enregistrées', 'تم حفظ {count} استعلامًا'],
  currentRequest: ['Current query', 'Requête en cours', 'الاستعلام الحالي'],
  openAdapter: ['Open adapter connection', 'Ouvrir la connexion adaptateur', 'فتح اتصال المحوّل'],
  adapterRequired: ['Connect and identify your OBDLink CX in Adapter before starting.', 'Connectez et identifiez votre OBDLink CX dans Adaptateur avant de commencer.', 'وصّل محوّل OBDLink CX وتحقق من هويته في صفحة المحوّل قبل البدء.'],
  offline: ['Offline · captures and saved records stay on this device. Upload when a connection is available.', 'Hors ligne · les captures et dossiers restent sur cet appareil. Envoyez-les lorsque la connexion revient.', 'غير متصل · تبقى القراءات والسجلات على هذا الجهاز. ارفعها عند توفر الاتصال.'],
  accessRequired: ['Your current garage role cannot view diagnostic records.', 'Votre rôle actuel ne permet pas de consulter les diagnostics.', 'لا تسمح صلاحيتك الحالية في الورشة بعرض سجلات التشخيص.'],
  readOnly: ['Your role can review saved results. A technician, manager or owner can capture and upload observations.', 'Votre rôle permet de consulter les résultats. Un technicien, responsable ou propriétaire peut capturer et envoyer des observations.', 'تتيح صلاحيتك مراجعة النتائج المحفوظة. يستطيع الفني أو المدير أو المالك تسجيل القراءات ورفعها.'],
  history: ['Saved captures', 'Captures enregistrées', 'التسجيلات المحفوظة'],
  cacheLimit: ['Refresh downloads up to the newest 1,000 shared captures. Older shared records can be paged through on the web dashboard; existing local captures stay on this device.', 'L’actualisation télécharge jusqu’aux 1 000 captures partagées les plus récentes. Les dossiers partagés plus anciens sont accessibles par pages sur le tableau de bord web ; les captures locales existantes restent sur cet appareil.', 'يجلب التحديث أحدث 1,000 تسجيل مشترك كحد أقصى. يمكن تصفّح السجلات المشتركة الأقدم على لوحة الويب؛ وتبقى التسجيلات المحلية الموجودة على هذا الجهاز.'],
  emptyHistory: ['No saved captures for this vehicle yet.', 'Aucune capture enregistrée pour ce véhicule.', 'لا توجد تسجيلات محفوظة لهذه السيارة بعد.'],
  allVehicles: ['All vehicles', 'Tous les véhicules', 'كل السيارات'],
  view: ['View result', 'Voir le résultat', 'عرض النتيجة'],
  selected: ['Selected result', 'Résultat sélectionné', 'النتيجة المختارة'],
  refresh: ['Refresh shared records', 'Actualiser les dossiers partagés', 'تحديث السجلات المشتركة'],
  reload: ['Reload local records', 'Recharger les dossiers locaux', 'إعادة تحميل السجلات المحلية'],
  loading: ['Loading saved captures…', 'Chargement des captures…', 'جارٍ تحميل التسجيلات المحفوظة…'],
  more: ['Load older captures', 'Charger les captures précédentes', 'تحميل التسجيلات الأقدم'],
  upload: ['Upload saved result', 'Envoyer le résultat enregistré', 'رفع النتيجة المحفوظة'],
  retryUpload: ['Confirm saved upload', 'Confirmer l’envoi enregistré', 'التحقق من الرفع المحفوظ'],
  uploadHelp: ['Shares this saved observation with your garage. It does not send commands to the vehicle.', 'Partage cette observation enregistrée avec votre garage. Aucune commande n’est envoyée au véhicule.', 'يشارك هذه القراءة المحفوظة مع ورشتك. لا يرسل أوامر إلى السيارة.'],
  local: ['Saved on this device', 'Enregistré sur cet appareil', 'محفوظ على هذا الجهاز'],
  sending: ['Uploading saved result…', 'Envoi du résultat enregistré…', 'جارٍ رفع النتيجة المحفوظة…'],
  uncertain: ['Upload confirmation pending', 'Confirmation d’envoi en attente', 'بانتظار تأكيد الرفع'],
  uncertainHelp: ['The server may have received this result. Confirm the same saved upload to resolve its status.', 'Le serveur a peut-être reçu ce résultat. Confirmez le même envoi enregistré pour vérifier son état.', 'قد يكون الخادم استلم النتيجة. تحقّق من عملية الرفع المحفوظة نفسها لحسم حالتها.'],
  sent: ['Shared with the garage', 'Partagé avec le garage', 'تمت المشاركة مع الورشة'],
  rejected: ['Upload not accepted', 'Envoi non accepté', 'لم يُقبل الرفع'],
  result: ['Capture result', 'Résultat de la capture', 'نتيجة التسجيل'],
  running: ['In progress', 'En cours', 'قيد التنفيذ'],
  complete: ['Capture completed', 'Capture terminée', 'اكتمل التسجيل'],
  partial: ['Partial capture', 'Capture partielle', 'تسجيل جزئي'],
  interrupted: ['Capture interrupted', 'Capture interrompue', 'توقف التسجيل'],
  failed: ['Capture failed', 'Échec de la capture', 'فشل التسجيل'],
  observationHelp: ['These are observations from the listed queries and ECUs at the capture time. They are not a complete inspection or a diagnosis of the cause.', 'Ces observations proviennent des requêtes et calculateurs indiqués au moment de la capture. Elles ne constituent ni une inspection complète ni un diagnostic de la cause.', 'هذه قراءات من الاستعلامات ووحدات التحكم المدرجة وقت التسجيل. لا تمثّل فحصًا شاملًا أو تشخيصًا لسبب العطل.'],
  startedAt: ['Started', 'Début', 'البداية'],
  endedAt: ['Finished', 'Fin', 'النهاية'],
  capturedAt: ['Captured', 'Capturé', 'وقت التسجيل'],
  receivedAt: ['Shared', 'Partagé', 'وقت المشاركة'],
  capturedBy: ['Captured by', 'Capturé par', 'سجّله'],
  fixture: ['TEST FIXTURE · simulated evidence', 'DONNÉES DE TEST · observations simulées', 'بيانات اختبار · قراءات محاكاة'],
  fixtureHelp: ['This record was produced by a test fixture. It does not demonstrate a physical adapter connection or vehicle compatibility.', 'Ce dossier provient d’un dispositif de test. Il ne démontre ni connexion physique à un adaptateur ni compatibilité d’un véhicule.', 'أُنتج هذا السجل من بيانات اختبار. لا يثبت اتصالًا فعليًا بمحوّل أو توافقًا مع سيارة.'],
  vin: ['Vehicle identity', 'Identité du véhicule', 'هوية السيارة'],
  selectedVin: ['VIN in the vehicle record', 'VIN du dossier véhicule', 'رقم الهيكل في سجل السيارة'],
  reportedVin: ['VIN reported by ECU', 'VIN indiqué par le calculateur', 'رقم الهيكل المبلّغ من وحدة التحكم'],
  vinMatches: ['Reported VIN matches the selected vehicle.', 'Le VIN reçu correspond au véhicule sélectionné.', 'يطابق رقم الهيكل المبلّغ السيارة المختارة.'],
  vinMismatch: ['VIN mismatch. This capture is linked to the selected record; verify the physical vehicle before using it.', 'VIN différent. Cette capture est liée au dossier sélectionné ; vérifiez le véhicule physique avant de l’utiliser.', 'رقم الهيكل غير مطابق. يرتبط التسجيل بالسجل المختار؛ تحقّق من السيارة الفعلية قبل استخدامه.'],
  vinConflicting: ['ECUs reported different VINs. Vehicle identity is unconfirmed.', 'Les calculateurs ont indiqué des VIN différents. L’identité du véhicule reste non confirmée.', 'أبلغت وحدات التحكم عن أرقام هيكل مختلفة. لم تُؤكّد هوية السيارة.'],
  vinNotReported: ['No valid VIN was reported. Vehicle identity is unconfirmed.', 'Aucun VIN valide n’a été reçu. L’identité du véhicule reste non confirmée.', 'لم يُبلّغ عن رقم هيكل صالح. لم تُؤكّد هوية السيارة.'],
  vinNotRecorded: ['This vehicle record has no VIN to compare. Verify the reported VIN.', 'Ce dossier véhicule ne contient aucun VIN à comparer. Vérifiez le VIN reçu.', 'لا يحتوي سجل السيارة على رقم هيكل للمقارنة. تحقّق من الرقم المبلّغ.'],
  notRecorded: ['Not recorded', 'Non enregistré', 'غير مسجّل'],
  ecu: ['ECU', 'Calculateur', 'وحدة التحكم'],
  noEcus: ['No valid ECU responses were decoded. This is not a zero-fault result.', 'Aucune réponse valide de calculateur n’a été décodée. Ce résultat ne signifie pas zéro défaut.', 'لم تُفك أي استجابة صالحة من وحدة تحكم. هذه النتيجة لا تعني عدم وجود أعطال.'],
  stored: ['Stored codes', 'Codes mémorisés', 'الأكواد المخزّنة'],
  pending: ['Pending codes', 'Codes en attente', 'الأكواد المعلّقة'],
  permanent: ['Permanent codes', 'Codes permanents', 'الأكواد الدائمة'],
  noCodes: ['Valid response · no codes reported in this group.', 'Réponse valide · aucun code indiqué dans ce groupe.', 'استجابة صالحة · لم تُبلّغ أكواد في هذه المجموعة.'],
  unknownCode: ['Definition unavailable in the current catalog.', 'Définition absente du catalogue actuel.', 'التعريف غير متوفر في الكتالوج الحالي.'],
  readings: ['Current data snapshot', 'Instantané des données courantes', 'لقطة البيانات الحالية'],
  noReadings: ['No valid numeric readings were recorded for this ECU.', 'Aucune valeur numérique valide enregistrée pour ce calculateur.', 'لم تُسجّل قراءات رقمية صالحة لوحدة التحكم هذه.'],
  milOn: ['Emissions warning lamp reported on', 'Voyant antipollution signalé allumé', 'مصباح تحذير الانبعاثات مُبلّغ بأنه مضاء'],
  milOff: ['Emissions warning lamp reported off', 'Voyant antipollution signalé éteint', 'مصباح تحذير الانبعاثات مُبلّغ بأنه مطفأ'],
  monitorCount: ['ECU-reported stored code count: {count}', 'Nombre de codes mémorisés indiqué : {count}', 'عدد الأكواد المخزّنة المبلّغ من الوحدة: {count}'],
  freeze: ['Freeze frame · frame 0', 'Données figées · trame 0', 'البيانات المجمدة · الإطار 0'],
  freezeTrigger: ['Trigger code', 'Code déclencheur', 'كود تفعيل اللقطة'],
  freezeNone: ['ECU reported no stored freeze frame. No freeze readings are shown.', 'Le calculateur indique l’absence de données figées. Aucune valeur figée n’est affichée.', 'أبلغت الوحدة بعدم وجود إطار بيانات مجمد محفوظ. لا تُعرض قراءات مجمدة.'],
  freezeUnavailable: ['A valid freeze frame could not be confirmed.', 'Aucune donnée figée valide n’a pu être confirmée.', 'تعذر تأكيد إطار بيانات مجمد صالح.'],
  freezeNotRequested: ['Freeze frame was not captured.', 'Les données figées n’ont pas été capturées.', 'لم يُسجّل إطار البيانات المجمد.'],
  noFreezeReadings: ['Trigger recorded; no valid frame readings were captured.', 'Déclencheur enregistré ; aucune valeur figée valide capturée.', 'تم تسجيل كود التفعيل؛ لم تُلتقط قراءات صالحة للإطار.'],
  queryEvidence: ['Query outcomes', 'Résultats des requêtes', 'نتائج الاستعلامات'],
  queryReceived: ['{ok}/{total} ECU responses decoded', '{ok}/{total} réponses de calculateurs décodées', 'فُكّت {ok}/{total} استجابة من وحدات التحكم'],
  noData: ['No data returned', 'Aucune donnée reçue', 'لم تُرجع بيانات'],
  notRequested: ['Not captured', 'Non capturé', 'لم يُسجّل'],
  noEcuResponse: ['This ECU did not return this data', 'Ce calculateur n’a pas renvoyé cette donnée', 'لم تُرجع هذه الوحدة البيانات المطلوبة'],
  negativeResponse: ['ECU rejected the request', 'Requête refusée par le calculateur', 'رفضت وحدة التحكم الطلب'],
  responsePending: ['ECU response pending; no final value', 'Réponse du calculateur en attente ; aucune valeur finale', 'استجابة الوحدة معلّقة؛ لا توجد قيمة نهائية'],
  invalidResponse: ['Malformed or inconsistent response', 'Réponse mal formée ou incohérente', 'استجابة مشوّهة أو غير متسقة'],
  adapterError: ['Adapter could not complete this query', 'L’adaptateur n’a pas pu terminer cette requête', 'تعذر على المحوّل إكمال الاستعلام'],
  negativeCode: ['Response code', 'Code de réponse', 'كود الاستجابة'],
  noQueries: ['No query evidence was saved.', 'Aucune réponse de requête n’a été enregistrée.', 'لم تُحفظ أدلة استعلامات.'],
  coverage: ['Coverage and qualification', 'Couverture et qualification', 'نطاق الدعم والتحقق'],
  implemented: ['Implemented software catalog', 'Catalogue logiciel implémenté', 'الكتالوج المنفّذ في البرنامج'],
  implementedHelp: ['Standard CAN emissions: supported-PID discovery, current data, stored / pending / permanent codes, VIN and freeze frame 0. Data availability depends on each ECU.', 'Antipollution CAN standard : PID disponibles, données courantes, codes mémorisés / en attente / permanents, VIN et données figées 0. Les données disponibles dépendent de chaque calculateur.', 'انبعاثات CAN القياسية: اكتشاف المعرّفات المدعومة، البيانات الحالية، الأكواد المخزّنة والمعلّقة والدائمة، رقم الهيكل والإطار المجمد 0. يعتمد توفر البيانات على كل وحدة تحكم.'],
  observed: ['Capabilities reported in this capture', 'Capacités indiquées dans cette capture', 'الإمكانات المبلّغ عنها في هذا التسجيل'],
  observedHelp: ['A reported PID bitmap is evidence from this ECU only. It does not qualify a model, model year, adapter or manufacturer system.', 'Une liste de PID reçue concerne uniquement ce calculateur. Elle ne qualifie ni modèle, ni année, ni adaptateur, ni système constructeur.', 'قائمة المعرّفات المبلّغة دليل خاص بهذه الوحدة فقط. لا تثبت توافق طراز أو سنة أو محوّل أو نظام تابع للشركة.'],
  noObserved: ['No valid supported-PID response recorded.', 'Aucune réponse valide de PID disponibles enregistrée.', 'لم تُسجّل استجابة صالحة للمعرّفات المدعومة.'],
  noPids: ['No supported PIDs reported in this page.', 'Aucun PID disponible indiqué dans cette page.', 'لم يُبلّغ عن معرّفات مدعومة في هذه الصفحة.'],
  service: ['Service', 'Service', 'الخدمة'],
  page: ['Page', 'Page', 'الصفحة'],
  physicalPending: ['Physical qualification: not tested', 'Qualification physique : non testée', 'التحقق الفعلي: لم يُختبر'],
  physicalHelp: ['0 vehicle configurations qualified. Adapter and vehicle checks are still required; test fixtures do not establish real-car support.', '0 configuration de véhicule qualifiée. Les essais avec adaptateur et véhicule restent nécessaires ; les données de test ne prouvent pas la compatibilité réelle.', 'لم يُعتمد أي تكوين سيارة بعد. لا تزال اختبارات المحوّل والسيارة مطلوبة؛ بيانات الاختبار لا تثبت دعم السيارات الفعلية.'],
  browserHelp: ['Review results shared from the mobile app. Vehicle captures are started explicitly on the phone connected to the adapter.', 'Consultez les résultats partagés depuis l’application mobile. Les captures sont lancées explicitement sur le téléphone connecté à l’adaptateur.', 'راجع النتائج المشتركة من تطبيق الهاتف. يبدأ التسجيل صراحةً من الهاتف المتصل بالمحوّل.'],
  queryCaution: ['No response, rejection and malformed data are not zero-code results.', 'Une absence de réponse, un refus ou une réponse mal formée ne signifie pas zéro code.', 'عدم الاستجابة والرفض والبيانات المشوّهة لا تعني عدم وجود أكواد.'],
  errorCancelled: ['Capture stopped. Any saved observations remain available.', 'Capture arrêtée. Les observations enregistrées restent disponibles.', 'أُوقف التسجيل. تبقى القراءات المحفوظة متاحة.'],
  errorConnection: ['The adapter connection ended. Reconnect before starting a new capture.', 'La connexion à l’adaptateur a été interrompue. Reconnectez-le avant une nouvelle capture.', 'انقطع اتصال المحوّل. أعد توصيله قبل بدء تسجيل جديد.'],
  errorAccess: ['Garage access changed. Refresh your session before continuing.', 'L’accès au garage a changé. Actualisez votre session avant de continuer.', 'تغيّرت صلاحيات الورشة. حدّث جلستك قبل المتابعة.'],
  errorBackground: ['Capture stopped when the app left the foreground. Start a new capture when ready.', 'La capture s’est arrêtée lorsque l’application a quitté le premier plan. Relancez-la lorsque vous êtes prêt.', 'توقف التسجيل عند خروج التطبيق من الواجهة. ابدأ تسجيلًا جديدًا عندما تكون جاهزًا.'],
  errorTimeout: ['The adapter did not finish in time. Review the saved result before starting another capture.', 'L’adaptateur n’a pas terminé à temps. Consultez le résultat enregistré avant une nouvelle capture.', 'لم يُكمل المحوّل العملية في الوقت المحدد. راجع النتيجة المحفوظة قبل بدء تسجيل آخر.'],
  errorProtocol: ['The adapter did not confirm the selected CAN protocol. Check the vehicle protocol before retrying.', 'L’adaptateur n’a pas confirmé le protocole CAN choisi. Vérifiez celui du véhicule avant de réessayer.', 'لم يؤكد المحوّل بروتوكول CAN المختار. تحقّق من بروتوكول السيارة قبل المحاولة مجددًا.'],
  errorStorage: ['The device could not save the observation. Check device storage before another capture.', 'L’appareil n’a pas pu enregistrer l’observation. Vérifiez son stockage avant une nouvelle capture.', 'تعذر حفظ القراءة على الجهاز. تحقّق من مساحة التخزين قبل تسجيل آخر.'],
  errorInterrupted: ['The app closed before this capture finished. Saved observations are retained as an interrupted result.', 'L’application s’est fermée avant la fin. Les observations enregistrées sont conservées comme résultat interrompu.', 'أُغلق التطبيق قبل اكتمال التسجيل. حُفظت القراءات السابقة كنتيجة متوقفة.'],
  errorNoVehicle: ['No valid vehicle response was received. Check the connection and selected protocol.', 'Aucune réponse valide du véhicule. Vérifiez la connexion et le protocole choisi.', 'لم تصل استجابة صالحة من السيارة. تحقّق من الاتصال والبروتوكول المختار.'],
  errorUnavailable: ['The garage service is unavailable. Saved local results remain on the device.', 'Le service du garage est indisponible. Les résultats locaux restent sur l’appareil.', 'خدمة الورشة غير متاحة. تبقى النتائج المحلية على الجهاز.'],
  errorSession: ['Sign in again to view or share garage records.', 'Reconnectez-vous pour consulter ou partager les dossiers du garage.', 'سجّل الدخول مجددًا لعرض سجلات الورشة أو مشاركتها.'],
  errorPermission: ['Your current role does not allow this action.', 'Votre rôle actuel ne permet pas cette action.', 'لا تسمح صلاحيتك الحالية بهذا الإجراء.'],
  errorFixture: ['Test fixtures cannot be uploaded to this garage service.', 'Les données de test ne peuvent pas être envoyées à ce service de garage.', 'لا يمكن رفع بيانات الاختبار إلى خدمة الورشة هذه.'],
  errorInvalidRecord: ['The saved result could not be verified. Refresh the records before continuing.', 'Le résultat enregistré n’a pas pu être vérifié. Actualisez les dossiers avant de continuer.', 'تعذر التحقق من النتيجة المحفوظة. حدّث السجلات قبل المتابعة.'],
  errorUnknown: ['The action could not be completed. Review the connection and saved records, then try again.', 'L’action n’a pas abouti. Vérifiez la connexion et les dossiers enregistrés, puis réessayez.', 'تعذر إكمال الإجراء. راجع الاتصال والسجلات المحفوظة ثم حاول مجددًا.'],
} as const satisfies Record<string, readonly [string, string, string]>;

export type DiagnosticTextKey = keyof typeof diagnosticMessages;
export const DIAGNOSTIC_TEXT_KEYS = Object.keys(diagnosticMessages) as DiagnosticTextKey[];
export function diagnosticText(locale: Locale, key: DiagnosticTextKey, values: Record<string, string | number> = {}): string {
  let value: string = diagnosticMessages[key][locale === 'fr' ? 1 : locale === 'ar' ? 2 : 0];
  for (const [name, replacement] of Object.entries(values)) value = value.replaceAll('{' + name + '}', String(replacement));
  return value;
}
export function diagnosticIssueKey(issue: string | null | undefined): DiagnosticTextKey {
  const keys: Record<string, DiagnosticTextKey> = {
    cancelled: 'errorCancelled', connection_lost: 'errorConnection', adapter_unavailable: 'adapterRequired', adapter_not_ready: 'adapterRequired', access_changed: 'errorAccess', access_required: 'errorPermission', backgrounded: 'errorBackground', command_timeout: 'errorTimeout', protocol_mismatch: 'errorProtocol', storage_failed: 'errorStorage', process_interrupted: 'errorInterrupted', no_vehicle_response: 'errorNoVehicle', response_pending: 'responsePending', invalid_response: 'invalidResponse', response_overflow: 'invalidResponse', adapter_error: 'adapterError', permission_denied: 'errorPermission', authentication_required: 'errorSession', session_expired: 'errorSession', csrf_invalid: 'errorSession', network_error: 'errorUnavailable', request_timeout: 'errorUnavailable', service_unavailable: 'errorUnavailable', database_unavailable: 'errorUnavailable', offline: 'offline', reconnect_before_send: 'offline', fixture_not_allowed: 'errorFixture', diagnostic_fixture_disabled: 'errorFixture', invalid_capture: 'errorInvalidRecord', invalid_diagnostic_session: 'errorInvalidRecord', corrupt_local_data: 'errorInvalidRecord', invalid_input: 'errorInvalidRecord', not_found: 'errorInvalidRecord', vehicle_required: 'chooseVehicle',
  };
  return keys[issue ?? ''] ?? 'errorUnknown';
}
export function diagnosticOutcomeKey(outcome: ObdCaptureOutcome): DiagnosticTextKey { return outcome; }
export function diagnosticUploadKey(state: LocalDiagnostic['uploadState']): DiagnosticTextKey { return state; }
export function diagnosticProtocolText(locale: Locale, protocol: ObdProtocol): string {
  const keys: Record<ObdProtocol, DiagnosticTextKey> = { 'can11-500': 'can11_500', 'can29-500': 'can29_500', 'can11-250': 'can11_250', 'can29-250': 'can29_250' };
  return diagnosticText(locale, keys[protocol]);
}
/** Strip controls and directional overrides from adapter/vehicle names, without hiding unknown codes. */
export function diagnosticDisplayText(value: string | null | undefined, maximum = 160): string {
  return Array.from((value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim()).slice(0, maximum).join('') || '—';
}
export function diagnosticVehicleLabel(vehicle: ObdVehicleSnapshot): string {
  return `${diagnosticDisplayText(vehicle.make, 80)} ${diagnosticDisplayText(vehicle.model, 80)} · ${vehicle.modelYear}`;
}
export function diagnosticDate(value: string | null, locale: Locale): string {
  return value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(locale === 'ar' ? 'ar-LB' : locale === 'fr' ? 'fr-FR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';
}
export function diagnosticNumber(value: number, locale: Locale): string {
  return Number.isFinite(value) ? new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(value) : '—';
}
export type DiagnosticFaultGroup = {
  status: 'stored' | 'pending' | 'permanent';
  state: 'reported' | 'noData' | 'notRequested' | 'noEcuResponse' | 'negativeResponse' | 'responsePending' | 'invalidResponse' | 'adapterError';
  codes: string[];
  capturedAt: string | null;
};
/** Use the actual query outcome for each ECU; an empty summary fault array is not evidence of zero codes. */
export function diagnosticFaultGroups(capture: ObdCapture, ecuId: string, decode: (request: ObdRequest, lines: readonly string[], protocol: ObdProtocol) => ObdDecodedQuery): DiagnosticFaultGroup[] {
  const requests = [{ request: '03', status: 'stored' }, { request: '07', status: 'pending' }, { request: '0A', status: 'permanent' }] as const;
  return requests.map(({ request, status }) => {
    const query = [...capture.queries].reverse().find(item => item.request === request);
    const base = { status, codes: [] as string[], capturedAt: query?.capturedAt ?? null };
    if (!query) return { ...base, state: 'notRequested' };
    const decoded = decode(request, query.lines, capture.protocol);
    if (decoded.status === 'no_data') return { ...base, state: 'noData' };
    if (decoded.status === 'adapter_error') return { ...base, state: 'adapterError' };
    const reply = decoded.ecus.find(item => item.ecuId === ecuId);
    if (reply?.pending) return { ...base, state: 'responsePending' };
    if (reply?.status === 'negative_response') return { ...base, state: 'negativeResponse' };
    if (reply?.status === 'invalid_response') return { ...base, state: 'invalidResponse' };
    if (reply?.status === 'ok' && reply.data?.kind === 'faults') return { ...base, state: 'reported', codes: reply.data.codes };
    if (decoded.status === 'invalid_response') return { ...base, state: 'invalidResponse' };
    return { ...base, state: 'noEcuResponse' };
  });
}
