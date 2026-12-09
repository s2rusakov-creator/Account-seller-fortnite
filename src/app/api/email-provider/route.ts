import { NextResponse } from 'next/server';
import { botEmailProvider } from '@/lib/bot-email-provider';
import { mailboxDomain } from '@/lib/email-provider';
import { readJsonObject } from '@/lib/request-json';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const body = await readJsonObject<{ email?: unknown }>(request);
  const email = body?.email;
  if (typeof email !== 'string' || !mailboxDomain(email)) {
    return NextResponse.json({ error: 'Некорректная почта.' }, { status: 400 });
  }
  try {
    return NextResponse.json({ provider: await botEmailProvider(request, email) ?? 'auto' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Не удалось проверить провайдера почты.' }, { status: 503 });
  }
}
