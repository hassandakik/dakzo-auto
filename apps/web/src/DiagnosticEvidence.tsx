import { useEffect, useRef, useState } from 'react';
import type { DiagnosticSession, Locale, WorkshopSnapshot } from '@dakzo/core';
import { diagnosticDate } from '@dakzo/core';
import type { DiagnosticsApi, EvidenceItem } from './diagnostics-client';

const translations = {
  en: { title: 'Evidence attachments', help: 'Plain-text .txt only (64 KiB max). Do not include passwords, customer contact information or secrets.', upload: 'Attach file', retry: 'Retry upload', download: 'Download', remove: 'Remove', confirm: 'Remove this evidence from the scan? The audit record will remain.', failed: 'Evidence could not be updated. Check the file, your access, or the connection.', name: 'Evidence file', cancel: 'Discard pending upload' },
  fr: { title: 'Pièces justificatives', help: 'Fichiers .txt uniquement (64 Kio max). Ne joignez ni mots de passe, ni coordonnées de clients, ni secrets.', upload: 'Joindre', retry: 'Réessayer', download: 'Télécharger', remove: 'Supprimer', confirm: 'Supprimer cette pièce du relevé ? La trace d’audit sera conservée.', failed: 'Impossible de mettre à jour la pièce. Vérifiez le fichier, vos droits ou votre connexion.', name: 'Fichier justificatif', cancel: 'Abandonner l’envoi' },
  ar: { title: 'مرفقات الأدلة', help: 'ملفات ‎.txt فقط (64 كيلوبايت كحد أقصى). لا ترفق كلمات مرور أو معلومات اتصال العملاء أو أسرارًا.', upload: 'إرفاق ملف', retry: 'إعادة المحاولة', download: 'تنزيل', remove: 'إزالة', confirm: 'إزالة هذا المرفق من الفحص؟ سيظل سجل التدقيق محفوظًا.', failed: 'تعذّر تحديث المرفق. تحقق من الملف أو الصلاحية أو الاتصال.', name: 'ملف المرفق', cancel: 'إلغاء الرفع المعلّق' },
} as const;

export function DiagnosticEvidence({ api, session, data, locale }: { api: DiagnosticsApi; session: DiagnosticSession; data: WorkshopSnapshot; locale: Locale }) {
  const t = translations[locale];
  const [items, setItems] = useState<EvidenceItem[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(false);
  const pending = useRef<{ id: string; filename: string; content: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const scope = { garageId: session.garageId, id: session.id };
  const canUpload = data.permissions.includes('diagnostics:run');
  const canRemove = canUpload && (data.role === 'owner' || data.role === 'manager');
  const refresh = async (controller: AbortController) => {
    const value = await api.listEvidence(scope, controller.signal);
    if (!controller.signal.aborted) setItems(value);
  };
  const run = async (doWork: (controller: AbortController) => Promise<void>) => {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setFailed(false);
    try { await doWork(controller); }
    catch { if (!controller.signal.aborted) setFailed(true); }
    finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  useEffect(() => {
    void run(refresh);
    return () => { request.current?.abort(); request.current = null; };
  }, [api, session.id, session.garageId]);
  const upload = () => run(async controller => {
    if (!pending.current) {
      if (!file || file.size > 65536 || file.size < 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}[.]txt$/.test(file.name)) throw new Error('invalid evidence');
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (controller.signal.aborted) return;
      pending.current = { id: crypto.randomUUID(), filename: file.name, content };
      setRetry(true);
    }
    await api.addEvidence(scope, pending.current, controller.signal);
    if (controller.signal.aborted) return;
    pending.current = null; setRetry(false); setFile(null);
    if (fileInput.current) fileInput.current.value = '';
    await refresh(controller);
  });
  return <section className="panel diagnostics-intro" aria-busy={busy} data-testid="diagnostics-evidence">
    <h3>{t.title}</h3><p>{t.help}</p>
    {failed && <p role="alert">{t.failed}</p>}
    <ul>{items.map(item => <li key={item.id}><bdi>{item.filename}</bdi>{' · '}<time dateTime={item.createdAt}>{diagnosticDate(item.createdAt, locale)}</time>
      <button type="button" className="button secondary small" disabled={busy} onClick={() => void run(async controller => {
        const value = await api.readEvidence(scope, item.id, controller.signal);
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([value.content], { type: 'text/plain;charset=utf-8' }));
        try { const link = document.createElement('a'); link.href = url; link.download = value.filename; link.click(); }
        finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      })}>{t.download}</button>
      {canRemove && <button type="button" className="button secondary small" disabled={busy} onClick={() => {
        if (window.confirm(t.confirm)) void run(async controller => { await api.removeEvidence(scope, item.id, controller.signal); await refresh(controller); });
      }}>{t.remove}</button>}
    </li>)}</ul>
    {canUpload && <div>
      <label>{t.name} <input ref={fileInput} type="file" accept=".txt,text/plain" disabled={busy || retry} onChange={event => setFile(event.target.files?.[0] ?? null)}/></label>
      <button type="button" className="button secondary" disabled={busy || (!file && !retry)} onClick={() => void upload()}>{retry ? t.retry : t.upload}</button>
      {retry && <button type="button" className="button secondary" disabled={busy} onClick={() => { pending.current = null; setRetry(false); setFile(null); if (fileInput.current) fileInput.current.value = ''; void run(refresh); }}>{t.cancel}</button>}
    </div>}
  </section>;
}
