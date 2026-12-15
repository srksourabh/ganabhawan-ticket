export type Role = 'customer' | 'owner' | 'inventory' | 'finance' | 'desk' | 'scanner' | 'supervisor';
export interface User { id: string; contact: string; name: string; role: Role; username?: string | null; password_hash?: string | null;
  /** Set only for a guest checkout session (auth.ts currentBuyer): when it started. Purchase-only; never an account session. */
  guestSince?: string; }
export interface Show { id: string; title: string; title_bn: string; troupe: string; synopsis: string; synopsis_bn: string; starts_at: string; ends_at: string; language: string; runtime: number; genre: string; artwork: string; status: string; sales_closes_at?: string | null;
  /** Bilingual subtitle, credits, cast and full synopsis (programme-content.ts; migration 0013). */
  programme_content?: import('./programme-content').ProgrammeContent;
  /** Bumped by every programme edit (optimistic concurrency for the admin editor). */
  version?: number; }
export interface Product { id: string; name: string; name_bn: string; category: string; kind: 'DAILY' | 'SEASON'; price: number; version: number; enabled: boolean; show_id: string | null; available: number; coverage: Show[]; /** Server-computed (availability.ts): only SELLABLE may be added to a cart. */ state?: 'SELLABLE' | 'SOLD_OUT' | 'CLOSED'; /** Why a CLOSED product is closed, when an admin closed online booking for it (Booking Sales Management or the programme's "On sale" switch): customers then see "Online booking closed", never "sold out". */ closedReason?: 'ONLINE_BOOKING_CLOSED'; /** All together only: the server-computed price breakdown (pricing.ts). */ pricing?: import('./pricing').SeasonPricing; /** Daily only: online seats of the zone (catalogue.ts). */ capacity?: number; }
export interface Festival { id: string; name: string; name_bn: string; venue: string; address: string; status: string; hold_minutes: number; max_quantity: number; entry_before: number; entry_after: number; physical_required: boolean; contact_email: string; terms: string; capacity_approved: boolean; policies_approved: boolean; theater_photo?: string; booking_opens_at?: string | null; season_closes_at?: string | null; }
