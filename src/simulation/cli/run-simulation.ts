import { config } from '../../server/config/env.ts';
import { createDatabase } from '../../database/connection.ts';
import { advanceSimulationDays, getSimulationStatus } from '../scheduler/simulation-engine.ts';

function main() {
  const db = createDatabase(config.databasePath);
  const before = getSimulationStatus(db);
  const targetDays = Math.max(0, before.totalDays - before.currentDay);
  console.log(
    `Running Yubi Sentinel simulation from day ${before.currentDay} for ${targetDays} days (seed=${before.seed})...`,
  );

  const summary = advanceSimulationDays(db, targetDays, { autoRebalance: true });
  console.log('Simulation completed:', summary);
  db.close();
}

main();
