/**
 * Job queue abstraction (system-architecture §3 "Job queue", §4.2). Decouples
 * slow/async work (feature extraction, decline detection) from the request path.
 *
 * Two implementations behind one interface, mirroring the DbClient pattern:
 *   - InMemoryJobQueue: deterministic, dependency-free — for tests and local dev.
 *   - PgBossJobQueue:    pg-boss on the existing Postgres — for production (no
 *                        separate broker needed on a single-VPS deployment).
 */
export type JobHandler<T> = (data: T) => Promise<void>;

export interface JobQueue {
  start(): Promise<void>;
  publish<T>(name: string, data: T): Promise<void>;
  work<T>(name: string, handler: JobHandler<T>): Promise<void>;
  stop(): Promise<void>;
}

/**
 * In-process queue. `publish` returns immediately (non-blocking, like a real
 * queue) and runs the handler on a microtask; `drain()` awaits all in-flight
 * jobs so tests can assert on the outcome deterministically.
 */
export class InMemoryJobQueue implements JobQueue {
  private handlers = new Map<string, JobHandler<unknown>>();
  private inflight = new Set<Promise<void>>();

  async start(): Promise<void> {}

  async work<T>(name: string, handler: JobHandler<T>): Promise<void> {
    this.handlers.set(name, handler as JobHandler<unknown>);
  }

  async publish<T>(name: string, data: T): Promise<void> {
    const handler = this.handlers.get(name);
    if (!handler) return; // no worker registered; drop (matches a queue with no consumer yet)
    const p = Promise.resolve().then(() => handler(data));
    const tracked = p.finally(() => this.inflight.delete(tracked));
    this.inflight.add(tracked);
  }

  /** Await all jobs published so far (test helper). */
  async drain(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  async stop(): Promise<void> {
    await this.drain();
  }
}

/**
 * pg-boss-backed queue. pg-boss is loaded lazily so the package doesn't require
 * a Postgres server unless this implementation is actually used.
 */
export class PgBossJobQueue implements JobQueue {
  // Loosely typed to avoid a hard import of pg-boss types at module load.
  private boss: { start(): Promise<unknown>; send(n: string, d: unknown): Promise<unknown>; work(n: string, h: (jobs: unknown) => Promise<void>): Promise<unknown>; stop(): Promise<unknown> } | null = null;

  constructor(private readonly connectionString: string) {}

  async start(): Promise<void> {
    const { default: PgBoss } = await import("pg-boss");
    this.boss = new PgBoss(this.connectionString) as unknown as typeof this.boss;
    await this.boss!.start();
  }

  async publish<T>(name: string, data: T): Promise<void> {
    await this.requireBoss().send(name, data);
  }

  async work<T>(name: string, handler: JobHandler<T>): Promise<void> {
    await this.requireBoss().work(name, async (jobs: unknown) => {
      // pg-boss may deliver a single job or a batch depending on version/config.
      const list = Array.isArray(jobs) ? jobs : [jobs];
      for (const job of list) {
        await handler((job as { data: T }).data);
      }
    });
  }

  async stop(): Promise<void> {
    await this.boss?.stop();
  }

  private requireBoss() {
    if (!this.boss) throw new Error("PgBossJobQueue.start() must be called before use");
    return this.boss;
  }
}
