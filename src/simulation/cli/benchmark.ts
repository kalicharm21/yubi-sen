import { createDatabase } from '../../database/connection.ts';
import { seedDatabase } from '../../database/seed-data.ts';
import { advanceSimulationDays } from '../scheduler/simulation-engine.ts';

function main() {
  const db = createDatabase(':memory:');
  const tSeed0 = performance.now();
  const seedRes = seedDatabase(db, { seed: 20260101, totalDays: 730 });
  const seedMs = performance.now() - tSeed0;

  const tSim0 = performance.now();
  const simRes = advanceSimulationDays(db, 730, { autoRebalance: true });
  const simMs = performance.now() - tSim0;

  console.log('=== Yubi Sentinel Performance Benchmark ===');
  console.log(`Seed (50 clients, 40 instruments, initial optimisation): ${seedMs.toFixed(1)} ms`);
  console.log(`730-Day Simulation (50 accounts, daily MTM, coupons, maturities, rebalancing): ${simMs.toFixed(1)} ms`);
  console.log(`Total End-to-End Elapsed: ${(seedMs + simMs).toFixed(1)} ms`);
  console.log('Simulation stats:', {
    initialOrders: seedRes.initialOrdersExecuted,
    simOrdersExecuted: simRes.ordersExecuted,
    couponsProcessed: simRes.couponsProcessed,
    maturitiesProcessed: simRes.maturitiesProcessed,
    complianceBreaches: simRes.complianceBreaches,
    finalAum: Number(simRes.totalAum.toFixed(2)),
  });
  db.close();
}

main();
