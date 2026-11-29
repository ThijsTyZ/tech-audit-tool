import { type AiGeneration, type AiService } from '../services/AiService';
import { type AspectId } from '../types';

/**
 * Records which models answered the AI calls of each aspect in an eval run. Aspects run one
 * after another, so every call belongs to the aspect last passed to `startAspect`. The model
 * comes from the call's usage, which names the model that actually answered after a fallback.
 */
export class ModelRecorder {
  public readonly service: AiService;
  private currentAspect: AspectId | undefined;
  private readonly modelsByAspect = new Map<AspectId, Set<string>>();

  public constructor(aiService: AiService) {
    const generateWithUsage = aiService.generateWithUsage?.bind(aiService);
    const record = (generation: AiGeneration): AiGeneration => {
      const model = generation.usage?.model;
      if (model !== undefined && this.currentAspect !== undefined) {
        const models = this.modelsByAspect.get(this.currentAspect) ?? new Set<string>();
        models.add(model);
        this.modelsByAspect.set(this.currentAspect, models);
      }
      return generation;
    };

    this.service = {
      async generate(prompt, systemPrompt): Promise<string> {
        if (generateWithUsage === undefined) return aiService.generate(prompt, systemPrompt);
        const { text } = record(await generateWithUsage(prompt, systemPrompt));
        return text;
      },
      ...(generateWithUsage === undefined
        ? {}
        : {
            generateWithUsage: async (prompt, systemPrompt, options): Promise<AiGeneration> =>
              record(await generateWithUsage(prompt, systemPrompt, options)),
          }),
      describeConfiguration: (): string =>
        aiService.describeConfiguration?.() ?? `custom:${aiService.constructor.name}`,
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

  /** Attributes the calls that follow to `aspect`. */
  public startAspect(aspect: AspectId): void {
    this.currentAspect = aspect;
  }

  /** The models that answered each aspect's calls, sorted; aspects without calls are left out. */
  public models(): ReadonlyMap<AspectId, ReadonlyArray<string>> {
    return new Map(
      [...this.modelsByAspect].map(([aspect, models]) => [
        aspect,
        [...models].toSorted((first, second) => first.localeCompare(second)),
      ]),
    );
  }
}
