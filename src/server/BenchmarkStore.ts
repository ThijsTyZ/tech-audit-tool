import fs from 'node:fs/promises';
import path from 'node:path';

import { type BenchmarkSubmission, parseBenchmarkSubmission } from '../core/Benchmark';

interface StoredSubmission {
  readonly receivedAt: string;
  readonly submission: BenchmarkSubmission;
}

interface StoreFile {
  readonly entries: ReadonlyArray<unknown>;
}

const millisecondsPerDay = 24 * 60 * 60 * 1000;

export interface BenchmarkStoreOptions {
  /** JSON file to persist to; omit for an in-memory store. */
  readonly filePath?: string;
  readonly retentionDays: number;
  /** Hard cap on distinct projects, bounding memory and disk regardless of traffic. */
  readonly maxProjects: number;
}

/**
 * Keeps the latest submission per anonymous project id, so re-running an audit
 * updates a project's position instead of letting one project skew the cohort.
 * Entries older than `retentionDays` are dropped on load, on every submission,
 * and whenever `pruneExpired` is called (the server runs it periodically).
 * Persists to a JSON file with atomic writes (temp file + rename); writes are serialized.
 */
export class BenchmarkStore {
  private readonly entries = new Map<string, StoredSubmission>();
  private pendingWrite: Promise<void> = Promise.resolve();

  public constructor(private readonly options: BenchmarkStoreOptions) {}

  public get size(): number {
    return this.entries.size;
  }

  public async load(now: Date = new Date()): Promise<void> {
    if (this.options.filePath === undefined) return;
    let raw: string;
    try {
      raw = await fs.readFile(this.options.filePath, 'utf8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    for (const entry of parsed.entries ?? []) {
      const stored = this.parseStoredEntry(entry);
      if (stored !== undefined) {
        this.entries.set(stored.submission.projectId, stored);
      }
    }
    const removedCount = this.removeExpired(now) + this.removeOverCapacity();
    if (removedCount > 0) {
      await this.persist();
    }
  }

  /** False when the store is full and this project is not already in it. */
  public canAccept(projectId: string): boolean {
    return this.entries.has(projectId) || this.entries.size < this.options.maxProjects;
  }

  /** Records a submission and returns every current peer (including this one). */
  public async add(
    submission: BenchmarkSubmission,
    now: Date = new Date(),
  ): Promise<ReadonlyArray<BenchmarkSubmission>> {
    this.entries.set(submission.projectId, { receivedAt: now.toISOString(), submission });
    this.removeExpired(now);
    await this.persist();
    return this.getSubmissions();
  }

  public getSubmissions(): ReadonlyArray<BenchmarkSubmission> {
    return [...this.entries.values()].map((entry) => entry.submission);
  }

  /** Drops entries past the retention window and persists if anything was removed. */
  public async pruneExpired(now: Date = new Date()): Promise<number> {
    const removedCount = this.removeExpired(now);
    if (removedCount > 0) {
      await this.persist();
    }
    return removedCount;
  }

  private parseStoredEntry(entry: unknown): StoredSubmission | undefined {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const { receivedAt, submission } = entry as Partial<Record<string, unknown>>;
    if (typeof receivedAt !== 'string' || Number.isNaN(Date.parse(receivedAt))) return undefined;
    const parsed = parseBenchmarkSubmission(submission);
    return parsed.isValid ? { receivedAt, submission: parsed.submission } : undefined;
  }

  /**
   * Enforces `maxProjects` for data loaded from disk (e.g. after lowering the cap):
   * keeps the most recently submitted projects and drops the oldest.
   */
  private removeOverCapacity(): number {
    const excessCount = this.entries.size - this.options.maxProjects;
    if (excessCount <= 0) return 0;
    const oldestFirst = [...this.entries.entries()].toSorted(
      ([, a], [, b]) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt),
    );
    for (const [projectId] of oldestFirst.slice(0, excessCount)) {
      this.entries.delete(projectId);
    }
    return excessCount;
  }

  private removeExpired(now: Date): number {
    const cutoff = now.getTime() - this.options.retentionDays * millisecondsPerDay;
    let removedCount = 0;
    for (const [projectId, entry] of this.entries) {
      if (Date.parse(entry.receivedAt) < cutoff) {
        this.entries.delete(projectId);
        removedCount++;
      }
    }
    return removedCount;
  }

  private persist(): Promise<void> {
    const filePath = this.options.filePath;
    if (filePath === undefined) return Promise.resolve();
    const content = JSON.stringify({ entries: [...this.entries.values()] } satisfies StoreFile);
    const write = async (): Promise<void> => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.tmp`;
      await fs.writeFile(temporaryPath, content);
      await fs.rename(temporaryPath, filePath);
    };
    this.pendingWrite = this.pendingWrite.then(write, write);
    return this.pendingWrite;
  }
}
