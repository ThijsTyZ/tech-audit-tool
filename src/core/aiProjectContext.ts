import { withAiService } from './AspectProfiler';
import { type AiGenerationOptions, type AiService } from '../services/AiService';
import { type AuditContext } from '../types';
import { toRelativePosixPath } from '../utils/fileFilters';
import { untrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** Longest README excerpt included, in characters. */
const maxReadmeLength = 3000;
/** Most entries listed per section (directories, extensions, scripts, dependencies). */
const maxListedEntries = 60;
/** Most extensions listed in the file-type breakdown. */
const maxListedExtensions = 15;

interface PackageManifest {
  readonly name?: string;
  readonly description?: string;
  readonly scripts?: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, unknown>>;
  readonly devDependencies?: Readonly<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The root `package.json`, read only when it is in the scanned file set: the result cache hashes
 * that set, so a manifest left out of it must not change the prompt either.
 */
async function readManifest(context: AuditContext): Promise<PackageManifest | undefined> {
  const isScanned = context.files.some(
    (file) => toRelativePosixPath(file, context.projectRoot) === 'package.json',
  );
  if (!isScanned) return undefined;
  try {
    const content = await context.readFile('package.json');
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function readReadmeExcerpt(context: AuditContext): Promise<string | undefined> {
  const readme = context.files
    .map((file) => toRelativePosixPath(file, context.projectRoot))
    .filter((file) => /^readme(?:\.md)?$/i.test(file))
    .toSorted((first, second) => first.localeCompare(second, 'en'))[0];
  if (readme === undefined) return undefined;
  try {
    const content = await context.readFile(readme);
    const trimmed = content.trim();
    if (trimmed === '') return undefined;
    return trimmed.length > maxReadmeLength
      ? `${trimmed.slice(0, maxReadmeLength)}… (truncated)`
      : trimmed;
  } catch {
    return undefined;
  }
}

/** `entries` sorted by name, capped, with a note on how many were left out. */
function listEntries(entries: ReadonlyArray<string>, limit = maxListedEntries): string {
  const sorted = entries.toSorted((first, second) => first.localeCompare(second, 'en'));
  const listed = sorted.slice(0, limit).join(', ');
  const remaining = sorted.length - limit;
  return remaining > 0 ? `${listed}, … (${remaining.toString()} more)` : listed;
}

function describeDependencies(dependencies: unknown): string | undefined {
  if (!isRecord(dependencies)) return undefined;
  const entries = Object.entries(dependencies).map(([name, version]) =>
    typeof version === 'string' ? `${name}@${version}` : name,
  );
  return entries.length === 0 ? undefined : listEntries(entries);
}

/** File counts per top-level directory and per extension. */
function describeFiles(context: AuditContext): ReadonlyArray<string> {
  const directoryCounts = new Map<string, number>();
  const extensionCounts = new Map<string, number>();
  for (const file of context.files) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    const slashIndex = relativePath.indexOf('/');
    const directory = slashIndex === -1 ? '(root)' : relativePath.slice(0, slashIndex);
    directoryCounts.set(directory, (directoryCounts.get(directory) ?? 0) + 1);
    const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    const dotIndex = fileName.lastIndexOf('.');
    const extension = dotIndex > 0 ? fileName.slice(dotIndex).toLowerCase() : '(none)';
    extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1);
  }

  const extensions = [...extensionCounts]
    .toSorted(([firstName, first], [secondName, second]) =>
      second === first ? firstName.localeCompare(secondName, 'en') : second - first,
    )
    .slice(0, maxListedExtensions)
    .map(([extension, count]) => `${extension} ${count.toString()}`)
    .join(', ');
  const directories = listEntries(
    [...directoryCounts].map(([directory, count]) => `${directory} (${count.toString()})`),
  );
  const extensionNote = extensions === '' ? '' : ` (${extensions})`;
  return [
    `Files: ${context.files.length.toString()}${extensionNote}`,
    ...(directories === '' ? [] : [`Top-level directories (file counts): ${directories}`]),
  ];
}

/**
 * A project overview that every AI aspect of a run gets ahead of its own system prompt, so the
 * provider can serve it from its prompt cache after the first call. Built only from data that
 * does not change during the run, and in a fixed order, so every call sends the same bytes.
 * Everything in it comes from the audited project, so it is wrapped as untrusted data.
 */
export async function buildAiProjectContext(context: AuditContext): Promise<string> {
  const manifest = await readManifest(context);
  const lines: Array<string> = [];
  if (typeof manifest?.name === 'string') lines.push(`Name: ${manifest.name}`);
  if (typeof manifest?.description === 'string') {
    lines.push(`Description: ${manifest.description}`);
  }
  lines.push(...describeFiles(context));
  if (isRecord(manifest?.scripts) && Object.keys(manifest.scripts).length > 0) {
    lines.push(`Scripts: ${listEntries(Object.keys(manifest.scripts))}`);
  }
  const dependencies = describeDependencies(manifest?.dependencies);
  if (dependencies !== undefined) lines.push(`Dependencies: ${dependencies}`);
  const devDependencies = describeDependencies(manifest?.devDependencies);
  if (devDependencies !== undefined) lines.push(`Dev dependencies: ${devDependencies}`);

  const readme = await readReadmeExcerpt(context);
  const sections = [
    'Project context for this audit. Every analysis in this run gets the same context: use it as background on the project, not as something to evaluate. The task follows after it.',
    untrustedDataPolicy,
    wrapUntrustedData('project overview', lines.join('\n')),
    ...(readme === undefined ? [] : [wrapUntrustedData('README excerpt', readme)]),
  ];
  return sections.join('\n\n');
}

/**
 * An AI service that sends `sharedContext` with every call, for providers to cache. The
 * context is built on the first call, so a run without AI calls never builds it. Services
 * without `generateWithUsage` cannot take it and are returned as they are.
 */
export function withSharedAiContext(
  aiService: AiService,
  buildSharedContext: () => Promise<string>,
): AiService {
  const generateWithUsage = aiService.generateWithUsage?.bind(aiService);
  if (generateWithUsage === undefined) return aiService;
  let sharedContext: Promise<string> | undefined;
  const generateWithContext: NonNullable<AiService['generateWithUsage']> = async (
    prompt,
    systemPrompt,
    options: AiGenerationOptions = {},
  ) => {
    sharedContext ??= buildSharedContext();
    return generateWithUsage(prompt, systemPrompt, {
      ...options,
      sharedContext: options.sharedContext ?? (await sharedContext),
    });
  };

  return {
    async generate(prompt, systemPrompt): Promise<string> {
      const { text } = await generateWithContext(prompt, systemPrompt);
      return text;
    },
    generateWithUsage: generateWithContext,
    // Keeps the result-cache key of the wrapped service, custom services included.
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

/**
 * The context the aspects of a run see: every AI aspect gets the same project overview first,
 * so the provider can cache it. Unchanged without an AI service or when
 * `aiCost.shouldShareProjectContext` is false. The audit and the eval both run aspects
 * through this, so the eval measures the prompts the audit sends.
 */
export function withSharedProjectContext(context: AuditContext): AuditContext {
  if (context.aiService === undefined || context.config.aiCost?.shouldShareProjectContext === false)
    return context;
  return withAiService(
    context,
    withSharedAiContext(context.aiService, () => buildAiProjectContext(context)),
  );
}
