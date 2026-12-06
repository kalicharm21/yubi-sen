import { config } from '../../server/config/env.ts';
import { createDatabase } from '../../database/connection.ts';
import { seedDatabase } from '../../database/seed-data.ts';

function main() {
  console.log(`Seeding Yubi Sentinel database at ${config.databasePath}...`);
  const t0 = performance.now();
  const db = createDatabase(config.databasePath);
  const summary = seedDatabase(db, {
    seed: config.simulationSeed,
    startDate: config.simulationStartDate,
    totalDays: config.simulationDays,
  });
  const elapsed = (performance.now() - t0).toFixed(1);
  console.log('Seed completed:', {
    ...summary,
    elapsedMs: Number(elapsed),
  });
  db.close();
}

main();
