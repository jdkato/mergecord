import { logger } from "../util/logger.js";

/**
 * Interval scheduling with overlap protection.
 *
 * A reconciliation sweep across a large community can outlast its own
 * interval. Letting a second sweep start on top of the first would double the
 * API traffic and race on the same members, so a still-running job simply
 * skips its next tick.
 */

const log = logger.child({ component: "scheduler" });

export interface ScheduledJob {
  name: string;
  intervalMs: number;
  run(): Promise<unknown>;
  /** Run once as soon as the scheduler starts. */
  runOnStart?: boolean;
}

export interface Scheduler {
  stop(): void;
}

export function startScheduler(jobs: ScheduledJob[]): Scheduler {
  const timers: NodeJS.Timeout[] = [];
  let stopped = false;

  for (const job of jobs) {
    let running = false;

    const tick = async () => {
      if (stopped) return;

      if (running) {
        log.warn("Skipping tick; previous run has not finished", { job: job.name });
        return;
      }

      running = true;
      const startedAt = Date.now();

      try {
        await job.run();
        log.debug("Job finished", { job: job.name, ms: Date.now() - startedAt });
      } catch (error) {
        // A failing job must not take the process down; the next tick retries.
        log.error("Job failed", {
          job: job.name,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        running = false;
      }
    };

    const timer = setInterval(tick, job.intervalMs);
    // Do not hold the event loop open purely for a timer.
    timer.unref();
    timers.push(timer);

    if (job.runOnStart) void tick();
  }

  log.info("Scheduler started", { jobs: jobs.map((job) => job.name) });

  return {
    stop() {
      stopped = true;
      for (const timer of timers) clearInterval(timer);
      log.info("Scheduler stopped");
    },
  };
}
