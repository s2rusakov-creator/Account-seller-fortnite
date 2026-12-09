export type EmailProvider = 'auto' | 'firstmail';

const PROVIDER_URLS: Record<string, string> = {
  'firstmail.ltd': 'https://firstmail.ltd',
  'firstmailmorty.com': 'https://firstmail.ltd',
  'hypercubemail.com': 'https://firstmail.ltd',
  'microversemail.com': 'https://firstmail.ltd',
  'glorzomail.com': 'https://firstmail.ltd',
  'gmail.com': 'https://mail.google.com',
  'outlook.com': 'https://outlook.live.com',
  'hotmail.com': 'https://outlook.live.com',
  'live.com': 'https://outlook.live.com',
  'yahoo.com': 'https://mail.yahoo.com',
  'mail.ru': 'https://e.mail.ru',
  'bk.ru': 'https://e.mail.ru',
  'inbox.ru': 'https://e.mail.ru',
  'list.ru': 'https://e.mail.ru',
  'rambler.ru': 'https://mail.rambler.ru',
  'yandex.ru': 'https://mail.yandex.ru',
  'ya.ru': 'https://mail.yandex.ru',
  'gmx.com': 'https://www.gmx.com',
};

export function mailboxDomain(email: string): string | undefined {
  return /^[^@\s]+@([^@\s]+)$/.exec(email.trim())?.[1]?.toLowerCase();
}

export function isKnownMailboxDomain(domain: string): boolean {
  return Object.hasOwn(PROVIDER_URLS, domain);
}

/** Confirmed aliases use exact matches; bot metadata also supports new aliases. */
export function emailProviderUrl(email: string, provider?: EmailProvider): string {
  const domain = mailboxDomain(email);
  if (!domain) return '';
  if (provider === 'firstmail') return 'https://firstmail.ltd';
  return isKnownMailboxDomain(domain) ? PROVIDER_URLS[domain] : `https://${domain}`;
}
