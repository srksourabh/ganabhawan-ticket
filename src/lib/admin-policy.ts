import type { Role } from './types';

/**
 * Who may use each admin area. The API routes enforce these server-side
 * (authenticated → assertRole); the dashboard only mirrors them to hide tabs.
 * The owner always passes (assertRole).
 */
export const ADMIN_POLICY = {
  catalogue: ['owner', 'inventory'],
  inventory: ['owner', 'inventory'],
  staff: ['owner'],
  metrics: ['owner', 'inventory', 'finance'],
  /** Scanner Management: physical ticket handover on/off (operations-settings.ts). */
  scanner: ['owner', 'inventory'],
  /** Booking Sales Management: online booking, daily, season and per-programme switches. */
  sales: ['owner', 'inventory'],
  /** Scan & Handover Logs, reports and CSV export (the same customer data as the sold-tickets sheet). */
  handoverLogs: ['owner', 'inventory', 'finance', 'desk'],
  /** Physical Ticket Collection Register (print): admin staff only, never gate staff. */
  collectionRegister: ['owner', 'inventory', 'finance', 'desk'],
} as const satisfies Record<string, readonly Role[]>;

/** Gate staff roles (they sign in at /gate/login). */
export const GATE_ROLES: readonly Role[] = ['scanner', 'supervisor'];
/** Who may read the central handover log (scanner dashboard and admin logs read the same records). */
export const HANDOVER_LOG_ROLES: readonly Role[] = [...GATE_ROLES, 'inventory', 'finance', 'desk'];
/** Roles the owner can create, reset and deactivate from the dashboard. Owners are managed with the operator CLI only. */
export const MANAGEABLE_STAFF_ROLES: readonly Role[] = ['scanner', 'supervisor', 'inventory', 'finance', 'desk'];
