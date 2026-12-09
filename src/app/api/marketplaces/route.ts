import { ADAPTERS } from '@/lib/marketplaces';
import { checkImageHosting } from '@/lib/marketplaces/image-hosting';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Which platforms are ready to receive an offer.
 *
 * Keys live server-side, so the browser cannot work this out on its own — and
 * without it the seller only discovers a missing key after filling in a price
 * and a password.
 */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get('check') === 'image-hosting') {
    return NextResponse.json(await checkImageHosting(), { headers: { 'cache-control': 'no-store' } });
  }
  return NextResponse.json({
    marketplaces: ADAPTERS.map((adapter) => ({
      id: adapter.id,
      label: adapter.label,
      configured: adapter.isConfigured(),
      missing: adapter.missingConfig(),
    })),
  });
}
