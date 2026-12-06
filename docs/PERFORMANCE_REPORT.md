# Yubi Sentinel Performance Optimization Report

**Target:** Complete reproducible 730-day simulation across 50 independent client accounts in **under 3 minutes (180 seconds)** while preserving 100% of market repricing, coupon accruals, maturities, rebalancing orders, compliance checks, and double-entry ledger postings.

---

## 1. Bottleneck Analysis

Profiling the initial 730-day simulation loop identified four primary bottlenecks:
1. **Repeated Coupon Schedule Construction:** `generateCouponSchedule` and `calculateAccruedInterest` walked multi-year backward month chains for every holding, compliance check, and valuation call across `730 x 50` account cycles.
2. **Repeated ISO Date Parsing:** Thousands of `new Date(Date.UTC(...))` allocations inside inner day-count difference calls.
3. **Database Round-Trips & Fsync Overhead:** Per-day `BEGIN/COMMIT` cycles (730 disk fsyncs), per-client `instruments` reloads, and inline `db.prepare()` compilation inside daily/client loops.
4. **Redundant Step-9 Re-Valuation:** Unconditionally recomputing full mark-to-market valuations for all 50 accounts at Step 9 even when only a subset executed Step-8 rebalancing orders.

---

## 2. Optimizations Implemented (Exact Parity Preserved)

1. **Bounded Static Coupon Schedule Cache (`src/engines/bond-pricing/bond-pricing-engine.ts`):** Added `getStaticCouponPeriods` (`STATIC_SCHEDULE_CACHE_MAX = 5,000`) so backward-aligned coupon dates depend only on static bond terms (`issueDate`, `maturityDate`, `couponFrequency`) and are sliced cleanly per `settlementDate`.
2. **Bounded UTC Date Epoch Cache (`src/shared/dates.ts`):** Added `ISO_CACHE_MAX = 20,000` memoizing validated YYYY-MM-DD -> UTC epoch milliseconds while keeping strict calendar validation on cache misses.
3. **Daily Accrued-Interest Precomputation (`src/engines/portfolio-valuation/portfolio-valuation-engine.ts`):** Added optional `precomputedAccruedByInst?: Map<string, number>` computed once per simulation day in `src/simulation/scheduler/simulation-engine.ts` (unit-tested for bit-for-bit parity against uncached valuation).
4. **Hoisted Optimiser Maps (`src/engines/portfolio-optimisation/portfolio-optimisation-engine.ts`):** Pre-grouped issuer and sector indices outside the iterative projection loop.
5. **SQLite WAL Tuning & Hoisted Prepared Statements (`src/database/connection.ts`, `src/simulation/scheduler/simulation-engine.ts`):** Enabled `PRAGMA synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -32000`; hoisted all `db.prepare()` statements outside daily/client loops; chunked writes in `100`-day `transaction(...).immediate()` batches (`chunkTx.immediate()`).
6. **Selective Step-9 Valuation (`src/simulation/scheduler/simulation-engine.ts`):** Reuses exact Step-7 valuation objects for accounts that had no Step-8 trade executions.

---

## 3. Measured Benchmark Results

- **Target SLA:** `<= 180,000 ms` (3 minutes)
- **Isolated One-Command Evaluation (`make run`, `./data/eval/yubi-sentinel-eval.db`, `seed=20260101`):**
  - Total Seed + 730-Day Simulation + 14-Invariant Audit: **14,437.14 ms (14.44 s)** (~12.5x faster than the 180s limit)
  - Executed Orders: **1,659** (`873` seed + `786` simulation), Rejected Pre-Trade: **769**, Total Compliance Checks: **31,564**, Compliance Breaches: **0**
  - Final Firm AUM: **INR 1,306,296,133.58**, Audit Events: **2,435**, All 14 Invariants: **PASS (`true`)**
- **In-Memory Benchmark (`npm run benchmark`):**
  - Seed (50 clients, 40 instruments, initial optimisation, 873 orders): **~2.6 s**
  - 730-Day Simulation: **~10.6 s**
