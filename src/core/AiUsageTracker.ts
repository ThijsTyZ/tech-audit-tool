import { estimateCallCostUsd } from '../services/aiPricing';
import {
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
  type AiTokenUsage,
} from '../services/AiService';
import {
  type AiAspectUsage,
  type AiCostConfig,
  type AiUsageReport,
  type AiUsageTotals,
  type AspectId,
  type AuditAspect,
} from '../types';

/** A USD amount with enough precision for cheap calls: `$0.0042`, `$1.25`. */
export function formatUsd(amount: number): string {
  return `$${amount.toFixed(amount !== 0 && amount < 0.01 ? 4 : 2)}`;
}

/** A token or call count with thousands separators: `45,210`. */
export function formatCount(count: number): string {
  return count.toLocaleString('en-US');
}

/**
 * The share of input tokens served from the provider's prompt cache (0–1), or undefined when
 * no input tokens were counted.
 */
export function cacheHitRate(
  totals: Pick<AiUsageTotals, 'inputTokens' | 'cacheReadInputTokens' | 'cacheWriteInputTokens'>,
): number | undefined {
  const promptTokens =
    totals.inputTokens + totals.cacheReadInputTokens + totals.cacheWriteInputTokens;
  return promptTokens === 0 ? undefined : totals.cacheReadInputTokens / promptTokens;
}

/** A 0–1 share as a whole percentage, with `<1%` for a small but non-zero share. */
export function formatShare(share: number): string {
  const percent = Math.round(share * 100);
  return percent === 0 && share > 0 ? '<1%' : `${percent.toString()}%`;
}

/** One line on prompt-cache reuse, or undefined when nothing was read from the cache. */
export function describeCacheReuse(totals: AiUsageTotals): string | undefined {
  const hitRate = cacheHitRate(totals);
  if (hitRate === undefined || totals.cacheReadInputTokens === 0) return undefined;
  return `${formatShare(hitRate)} of input tokens (${formatCount(totals.cacheReadInputTokens)}) were read from the prompt cache`;
}

/** Thrown by a tracked AI service once the AI budget has run out; aspects treat it as an AI failure. */
export class AiBudgetExceededError extends Error {
  public constructor(limitUsd: number) {
    super(`AI budget of ${formatUsd(limitUsd)} used up; no further AI calls are made`);
    this.name = 'AiBudgetExceededError';
  }
}

/**
 * A billionth of a dollar. Summing call costs as floating-point numbers can land a hair
 * below the real total (three $0.60 calls give 1.7999999999999998), which must not buy
 * another call once the budget is reached.
 */
const budgetToleranceUsd = 1e-9;

interface MutableTotals {
  callCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
  estimatedCostUsd: number;
  unpricedCallCount: number;
}

interface AspectEntry {
  readonly aspectName: string;
  readonly totals: MutableTotals;
  readonly models: Set<string>;
  isLimitedByBudget: boolean;
}

function emptyTotals(): MutableTotals {
  return {
    callCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    estimatedCostUsd: 0,
    unpricedCallCount: 0,
  };
}

function freezeTotals(totals: MutableTotals): AiUsageTotals {
  return { ...totals };
}

/**
 * Counts the tokens and estimated cost of the AI calls each aspect makes during one run,
 * and enforces the AI budget: once the estimated spend reaches it, further calls are
 * refused. Calls already in flight finish, so the spend can end slightly above the budget.
 */
export class AiUsageTracker {
  private readonly entries = new Map<AspectId, AspectEntry>();
  private readonly total = emptyTotals();
  private blockedCallCount = 0;
  private pendingCallCount = 0;
  private readonly unpricedModelWarnings = new Set<string>();

  public constructor(private readonly config: AiCostConfig = {}) {}

  public isBudgetExhausted(): boolean {
    const { budgetUsd } = this.config;
    return budgetUsd !== undefined && this.total.estimatedCostUsd >= budgetUsd - budgetToleranceUsd;
  }

  /** Whether the budget limited this aspect: it ran without AI or had calls refused. */
  public isLimited(aspectId: AspectId): boolean {
    return this.entries.get(aspectId)?.isLimitedByBudget === true;
  }

  /** Records that the aspect runs without AI (or not at all) because the budget ran out. */
  public markLimited(aspect: Pick<AuditAspect, 'id' | 'name'>): void {
    this.entryFor(aspect).isLimitedByBudget = true;
  }

  /** An AI service that attributes its calls to `aspect` and refuses calls past the budget. */
  public serviceFor(aspect: Pick<AuditAspect, 'id' | 'name'>, aiService: AiService): AiService {
    const generateWithUsage = async (
      prompt: string,
      systemPrompt?: string,
      options?: AiGenerationOptions,
    ): Promise<AiGeneration> => {
      const { budgetUsd } = this.config;
      if (budgetUsd !== undefined && this.isBudgetExhausted()) {
        this.blockedCallCount += 1;
        this.markLimited(aspect);
        throw new AiBudgetExceededError(budgetUsd);
      }
      // A call that outlives its timed-out aspect is still billed: until it answers, the
      // report says that it is missing.
      this.pendingCallCount += 1;
      try {
        const generation =
          aiService.generateWithUsage === undefined
            ? { text: await aiService.generate(prompt, systemPrompt) }
            : await aiService.generateWithUsage(prompt, systemPrompt, options);
        this.record(aspect, generation.usage);
        return generation;
      } finally {
        this.pendingCallCount -= 1;
      }
    };

    return {
      async generate(prompt, systemPrompt): Promise<string> {
        const { text } = await generateWithUsage(prompt, systemPrompt);
        return text;
      },
      generateWithUsage,
      setModel(model): void {
        aiService.setModel(model);
      },
      setEffort(effort): void {
        aiService.setEffort(effort);
      },
      getAvailableModels(): Promise<ReadonlyArray<string>> {
        return aiService.getAvailableModels();
      },
    };
  }

  /**
   * The usage so far, or undefined when no aspect used AI and no budget is set. Calls still
   * in flight are not in the totals; `pendingCallCount` says how many there are.
   */
  public report(): AiUsageReport | undefined {
    const { budgetUsd } = this.config;
    const pendingCallCount = this.pendingCallCount;
    if (this.entries.size === 0 && budgetUsd === undefined && pendingCallCount === 0) {
      return undefined;
    }

    const aspects: Array<AiAspectUsage> = [...this.entries].map(([aspectId, entry]) => ({
      aspectId,
      aspectName: entry.aspectName,
      ...freezeTotals(entry.totals),
      models: [...entry.models].toSorted((a, b) => a.localeCompare(b)),
      isLimitedByBudget: entry.isLimitedByBudget,
    }));

    return {
      aspects,
      total: freezeTotals(this.total),
      ...(budgetUsd === undefined
        ? {}
        : {
            budget: {
              limitUsd: budgetUsd,
              spentUsd: this.total.estimatedCostUsd,
              isExhausted: this.isBudgetExhausted(),
              blockedCallCount: this.blockedCallCount,
            },
          }),
      ...(pendingCallCount === 0 ? {} : { pendingCallCount }),
    };
  }

  private entryFor(aspect: Pick<AuditAspect, 'id' | 'name'>): AspectEntry {
    let entry = this.entries.get(aspect.id);
    if (entry === undefined) {
      entry = {
        aspectName: aspect.name,
        totals: emptyTotals(),
        models: new Set(),
        isLimitedByBudget: false,
      };
      this.entries.set(aspect.id, entry);
    }
    return entry;
  }

  private record(aspect: Pick<AuditAspect, 'id' | 'name'>, usage: AiTokenUsage | undefined): void {
    const entry = this.entryFor(aspect);
    const cost = usage === undefined ? undefined : estimateCallCostUsd(usage, this.config.pricing);
    for (const totals of [entry.totals, this.total]) {
      totals.callCount += 1;
      if (usage !== undefined) {
        totals.inputTokens += usage.inputTokens;
        totals.outputTokens += usage.outputTokens;
        totals.cacheReadInputTokens += usage.cacheReadInputTokens ?? 0;
        totals.cacheWriteInputTokens += usage.cacheWriteInputTokens ?? 0;
      }
      if (cost === undefined) {
        totals.unpricedCallCount += 1;
      } else {
        totals.estimatedCostUsd += cost;
      }
    }
    if (usage !== undefined) entry.models.add(usage.model);
    if (usage !== undefined && cost === undefined) this.warnUnpricedModel(usage.model);
  }

  private warnUnpricedModel(model: string): void {
    if (this.unpricedModelWarnings.has(model)) return;
    this.unpricedModelWarnings.add(model);
    const budgetNote =
      this.config.budgetUsd === undefined ? '' : ' Its calls do not count against the AI budget.';
    console.warn(
      `Warning: no price known for AI model "${model}", so its cost is not estimated.${budgetNote} Add it under "aiCost.pricing" in .techauditrc.json.`,
    );
  }
}
