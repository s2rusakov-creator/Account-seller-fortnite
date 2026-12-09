import { fetchGameboostTemplate } from '@/lib/marketplaces/gameboost';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/** The current game schema for comparison with the adapter's field mapping. */
export async function GET(request: Request) {
  const slug = new URL(request.url).searchParams.get('slug') ?? 'fortnite';
  try {
    return NextResponse.json({ slug, template: await fetchGameboostTemplate(slug) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Не удалось получить шаблон' },
      { status: 502 },
    );
  }
}
