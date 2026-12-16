export const supportTopics = ['access', 'workshop', 'sync', 'diagnostics', 'other'] as const;
export type SupportTopic = typeof supportTopics[number];

export function supportSummary(topic: unknown, locale: unknown, connection: unknown): string {
  const safeTopic = supportTopics.find(item => item === topic) ?? 'other';
  const safeLocale = locale === 'ar' || locale === 'fr' ? locale : 'en';
  const safeConnection = connection === 'online' || connection === 'offline' ? connection : 'unknown';
  return [
    'DAKZO Auto support summary',
    'format=1',
    'surface=web',
    'category=' + safeTopic,
    'language=' + safeLocale,
    'browser_network_hint=' + safeConnection,
    '',
  ].join('\n');
}
