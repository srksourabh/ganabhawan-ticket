import HandoverApp from '@/components/handover/HandoverApp';

/**
 * Physical ticket handover (scanner staff). The door admission scanner moved to /gate/admission.
 * Every rule (who may use it, whether collection is open, eligibility, duplicates) is enforced by
 * the /api/handover endpoints; this page only presents them.
 */
export default function GatePage() {
  return <HandoverApp />;
}
