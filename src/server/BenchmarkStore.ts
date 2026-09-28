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

/**
 * Keeps the latest submission per anonymous project id, so re-running an audit
 * updates a project's position instead of letting one project skew the cohort.
 * Entries older than `retentionDays` are dropped. Persists to a JSON file with
 * atomic writes (temp file + rename); writes are serialized.
 */
export class BenchmarkStore {
  private readonly entries = new Map<string, StoredSubmission>();
  private pendingWrite: Promise<void> = Promise.resolve();

  public constructor(
    private readonly filePath: string | undefined,
    private readonly retentionDays: number,
  ) {}

  public get size(): number {
    return this.entries.size;
  }

  public async load(): Promise<void> {
    if (this.filePath === undefined) return;
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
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
  }

  /** Records a submission and returns every current peer (including this one). */
  public async add(
    submission: BenchmarkSubmission,
    now: Date = new Date(),
  ): Promise<ReadonlyArray<BenchmarkSubmission>> {
    this.entries.set(submission.projectId, { receivedAt: now.toISOString(), submission });
    this.pruneExpired(now);
    await this.persist();
    return this.getSubmissions();
  }

  public getSubmissions(): ReadonlyArray<BenchmarkSubmission> {
    return [...this.entries.values()].map((entry) => entry.submission);
  }

  private parseStoredEntry(entry: unknown): StoredSubmission | undefined {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const { receivedAt, submission } = entry as Partial<Record<string, unknown>>;
    if (typeof receivedAt !== 'string' || Number.isNaN(Date.parse(receivedAt))) return undefined;
    const parsed = parseBenchmarkSubmission(submission);
    return parsed.isValid ? { receivedAt, submission: parsed.submission } : undefined;
  }

  private pruneExpired(now: Date): void {
    const cutoff = now.getTime() - this.retentionDays * millisecondsPerDay;
    for (const [projectId, entry] of this.entries) {
      if (Date.parse(entry.receivedAt) < cutoff) {
        this.entries.delete(projectId);
      }
    }
  }

  private persist(): Promise<void> {
    const filePath = this.filePath;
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
