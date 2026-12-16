/** EXPLAIN ANALYZE of the all-tickets query behind the handover summary (loopback, synthetic data). */
import { useLiveStagingEnv as applyLiveStagingEnv } from '../helpers/fixtures';
applyLiveStagingEnv();
const { UNITS_SQL } = await import('../../src/lib/handover');
const { query } = await import('../../src/lib/db');
const plan = await query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS OFF, COSTS OFF) ${UNITS_SQL} ORDER BY b.created_at, b.reference, t.ordinal`);
for (const r of plan) { const l = r['QUERY PLAN']; if (/Scan|Execution|Loop|SubPlan|Filter/.test(l)) console.log(l.slice(0, 150)); }
process.exit(0);
