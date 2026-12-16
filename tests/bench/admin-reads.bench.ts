/**
 * Admin read benchmark on SYNTHETIC data (loopback PostgreSQL only):
 *   DATABASE_URL=postgres://…@127.0.0.1:…/bench npx tsx tests/bench/admin-reads.bench.ts [sizes] [concurrency]
 * For each size it reseeds, then times the Scan & Handover summary, Scanner Management, the
 * Collection Report and (when present) the Collection Register, once cold and at each concurrency.
 * Prints medians/p95 in ms. Numbers are machine-specific: compare runs on one machine only.
 */
import { performance } from 'node:perf_hooks';
import { useLiveStagingEnv as applyLiveStagingEnv, resetDatabase } from '../helpers/fixtures';
import { bulkSeed } from '../helpers/bulk-seed';

applyLiveStagingEnv();
process.env.DB_POOL_MAX = '20';
const sizes = (process.argv[2] ?? '500,1000,2000,5000').split(',').map(Number);
const levels = (process.argv[3] ?? '5,10,25,50').split(',').map(Number);

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };

async function main() {
  const log = await import('../../src/lib/handover-log');
  const register = await import('../../src/lib/collection-register').catch(() => null);
  const ops: [string, () => Promise<unknown>][] = [
    ['summary', () => log.handoverSummary()],
    ['scanner', () => log.scannerDashboard()],
    ['report', () => log.handoverReport({})],
  ];
  if (register) ops.push(['register', () => register.collectionRegister({}, { actorId: null })]);
  console.log('size,op,concurrency,median_ms,p95_ms,max_ms,failures');
  for (const size of sizes) {
    await resetDatabase();
    const seeded = await bulkSeed(size);
    console.log(`# seeded ${seeded.lines} lines, ${seeded.customers} customers, ${seeded.tickets} tickets, ${seeded.handedOverTickets} handed over`);
    for (const [name, op] of ops) {
      await op(); // warm-up
      const one: number[] = [];
      for (let i = 0; i < 5; i += 1) { const t = performance.now(); await op(); one.push(performance.now() - t); }
      console.log(`${size},${name},1,${pct(one, 0.5)},${pct(one, 0.95)},${Math.round(Math.max(...one))},0`);
      for (const n of levels) {
        let failures = 0;
        const times = await Promise.all(Array.from({ length: n }, async () => { const t = performance.now(); try { await op(); } catch { failures += 1; } return performance.now() - t; }));
        console.log(`${size},${name},${n},${pct(times, 0.5)},${pct(times, 0.95)},${Math.round(Math.max(...times))},${failures}`);
      }
    }
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
