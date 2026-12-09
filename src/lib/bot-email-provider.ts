import { isKnownMailboxDomain, mailboxDomain, type EmailProvider } from './email-provider';

/** The bot stores the provider on import, independently of the mailbox domain. */
export async function botEmailProvider(request: Request, email: string | undefined): Promise<EmailProvider | undefined> {
  const caller = request.headers.get('x-caller') ?? '';
  const chatId = Number(caller.slice(3));
  const base = process.env.BOT_NOTIFY_URL, key = process.env.BOT_NOTIFY_KEY;
  const domain = email ? mailboxDomain(email) : undefined;
  if (!email || !domain || !caller.startsWith('tg:') || !Number.isSafeInteger(chatId) || chatId <= 0 || !base || !key) return undefined;
  try {
    const response = await fetch(new URL('/api/mailbox-provider', base), {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ chatId, email }),
    });
    if (!response.ok) throw new Error('Unavailable');
    const data = await response.json() as { found?: boolean; provider?: string };
    if (!data.found) return undefined;
    if (data.provider === 'firstmail') return 'firstmail';
    if (data.provider === 'cloudflare') return 'auto';
    throw new Error('Unknown provider');
  } catch {
    if (isKnownMailboxDomain(domain)) return 'auto';
    throw new Error('Не удалось проверить провайдера почты в боте. Повторите попытку.');
  }
}
