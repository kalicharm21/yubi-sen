import { startServer } from './index.ts';

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
