import { useState } from 'react';
import type { Locale } from '@dakzo/core';
import { supportSummary, supportTopics } from './support-summary';
import type { SupportTopic } from './support-summary';

const labels = {
  en: { title: 'Prepare a support summary', hint: 'Preview a small file you can share yourself. It contains no account, garage, customer, or vehicle details. Nothing is sent.', topic: 'Issue category', preview: 'Support summary preview', save: 'Download support summary', access: 'Account access', workshop: 'Workshop records', sync: 'Offline or sync', diagnostics: 'Diagnostics', other: 'Other' },
  fr: { title: 'Préparer un résumé pour le support', hint: 'Prévisualisez un petit fichier à partager vous-même. Il ne contient aucune donnée de compte, de garage, de client ou de véhicule. Rien n’est envoyé.', topic: 'Catégorie du problème', preview: 'Aperçu du résumé', save: 'Télécharger le résumé', access: 'Accès au compte', workshop: 'Dossiers de l’atelier', sync: 'Hors ligne ou synchronisation', diagnostics: 'Diagnostics', other: 'Autre' },
  ar: { title: 'إعداد ملخص للدعم', hint: 'عاين ملفاً صغيراً يمكنك مشاركته بنفسك. لا يتضمن تفاصيل الحساب أو المرأب أو العميل أو المركبة. لا يتم إرسال أي شيء.', topic: 'فئة المشكلة', preview: 'معاينة ملخص الدعم', save: 'تنزيل ملخص الدعم', access: 'الوصول إلى الحساب', workshop: 'سجلات الورشة', sync: 'العمل دون اتصال أو المزامنة', diagnostics: 'التشخيص', other: 'أخرى' },
} satisfies Record<Locale, Record<SupportTopic | 'title' | 'hint' | 'topic' | 'preview' | 'save', string>>;

export default function SupportSummary({ locale }: { locale: Locale }) {
  const copy = labels[locale];
  const [topic, setTopic] = useState<SupportTopic>('other');
  const [visible, setVisible] = useState(false);
  const [connection, setConnection] = useState<'online' | 'offline' | 'unknown'>('unknown');
  const summary = supportSummary(topic, locale, connection);
  const download = () => {
    const href = URL.createObjectURL(new Blob([summary], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'dakzo-support-summary.txt';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 1_000);
  };
  return <section className="panel account-card" aria-labelledby="support-summary-title">
    <header className="account-card-heading"><h2 id="support-summary-title">{copy.title}</h2><p>{copy.hint}</p></header>
    <div className="account-form">
      <label>{copy.topic}<select value={topic} onChange={event => { setTopic(event.currentTarget.value as SupportTopic); setVisible(false); }}>{supportTopics.map(item => <option value={item} key={item}>{copy[item]}</option>)}</select></label>
      <div className="account-actions"><button className="button secondary" type="button" onClick={() => { setConnection(navigator.onLine ? 'online' : 'offline'); setVisible(true); }}>{copy.preview}</button></div>
      {visible && <>
        <label>{copy.preview}<textarea readOnly rows={6} value={summary} dir="ltr" spellCheck={false}/></label>
        <div className="account-actions"><button className="button secondary" type="button" onClick={download}>{copy.save}</button></div>
      </>}
    </div>
  </section>;
}
