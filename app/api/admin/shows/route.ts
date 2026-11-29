import { authenticated } from '@/lib/auth';
import { adminCatalogue, upsertShow, type ShowInput } from '@/lib/catalogue';
import { jsonOk, jsonError, readJson } from '@/lib/http';
import { PROGRAMME_REQUEST_MAX_BYTES, PROGRAMME_TOO_LARGE_MESSAGE } from '@/lib/programme-content';

const STAFF_ROLES = ['owner', 'inventory'] as const;

export async function GET(): Promise<Response> {
  try {
    await authenticated([...STAFF_ROLES]);
    const { shows, programmeContentReady } = await adminCatalogue();
    // programmeContentReady: migration 0013 applied (bilingual details can be saved).
    return jsonOk({ shows, programmeContentReady });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await authenticated([...STAFF_ROLES]);
    // No synopsis length limit; only the whole request is bounded (413 with a clear message).
    const body = await readJson<Partial<ShowInput>>(request, { maxBytes: PROGRAMME_REQUEST_MAX_BYTES, tooLargeMessage: PROGRAMME_TOO_LARGE_MESSAGE });
    const show = await upsertShow(user, {
      title: body.title ?? '',
      titleBn: body.titleBn ?? '',
      troupe: body.troupe ?? '',
      synopsis: body.synopsis ?? '',
      synopsisBn: body.synopsisBn ?? '',
      startsAt: body.startsAt ?? '',
      runtime: Number(body.runtime ?? 0),
      genre: body.genre ?? '',
      language: body.language,
      artwork: body.artwork,
      status: body.status,
      salesClosesAt: body.salesClosesAt,
      venue: body.venue,
      prices: body.prices,
      // Excluded from All Together unless the admin ticks it (programme-inclusion.ts).
      allTogether: body.allTogether === true,
      // English and Bengali subtitle, credits, cast and full synopsis (validated in catalogue.ts).
      content: body.content,
    });
    return jsonOk(show, 201);
  } catch (error) {
    return jsonError(error);
  }
}
