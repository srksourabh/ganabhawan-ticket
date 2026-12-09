import { NextResponse } from 'next/server';
import { loadOperationsSettings, publicSalesControls } from '@/lib/operations-settings';

/**
 * Whether online booking is open (Booking Sales Management), for pages that do not load the
 * catalogue (home, cart). Only the three switches: no staff names or times. The purchase APIs
 * enforce the switches themselves; this only explains a closure.
 */
export async function GET() {
  try {
    return NextResponse.json(publicSalesControls(await loadOperationsSettings()), { headers: { 'Cache-Control': 'public, max-age=15, stale-while-revalidate=60' } });
  } catch {
    return NextResponse.json({ error: 'Unavailable.' }, { status: 503 });
  }
}
