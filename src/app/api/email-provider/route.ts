import { NextResponse } from 'next/server';
import { botEmailProvider } from '@/lib/bot-email-provider';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const { email } = await request.json() as { email?: string };
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(email.trim())) {
      return NextResponse.json({ error: 'Некорректная почта.' }, { status: 400 });
    }
    return NextResponse.json({ provider: await botEmailProvider(request, email) ?? 'auto' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Не удалось проверить провайдера почты.' }, { status: 503 });
  }
}
