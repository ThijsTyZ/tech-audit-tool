import fastGlob from 'fast-glob';

import { FileSystemAuditContext } from './AuditContext';
import { type CodebaseIndex, type ModuleFacts } from './CodebaseIndex';
import { loadConfig } from './ConfigLoader';
import { type AiService } from '../services/AiService';
import { parseAiResponse } from '../utils/aiResponseParser';

export type QueryConfidence = 'high' | 'medium' | 'low';

/** A file (and optionally a line) the answer points to. */
export interface QueryReference {
  readonly filePath: string;
  readonly line?: number;
  readonly reason: string;
}

export interface QueryAnswer {
  readonly question: string;
  readonly answer: string;
  readonly references: ReadonlyArray<QueryReference>;
  readonly confidence: QueryConfidence;
  /** References the AI cited that do not exist in the index (dropped as hallucinations). */
  readonly droppedReferenceCount: number;
  /** Files whose source was sent to the AI, most relevant first. */
  readonly inspectedFiles: ReadonlyArray<string>;
}

export interface CodebaseQueryOptions {
  /** Maximum number of files whose source is included in the prompt. */
  readonly maxSourceFiles?: number;
  /** Character budget for the structural index section of the prompt. */
  readonly indexCharacterBudget?: number;
  /** Character budget per included source file. */
  readonly sourceCharacterBudget?: number;
  /**
   * Cosine similarity of the question to each module (local embeddings, see `EmbeddingIndex`).
   * When given, the most similar modules rank higher, so questions that share no words with
   * file or symbol names still find the right files.
   */
  readonly semanticSimilarities?: ReadonlyMap<string, number>;
}

interface RawQueryReference {
  readonly filePath?: unknown;
  readonly line?: unknown;
  readonly reason?: unknown;
}

interface RawQueryResponse {
  readonly answer?: unknown;
  readonly references?: unknown;
  readonly confidence?: unknown;
}

const defaultMaxSourceFiles = 8;
const defaultIndexCharacterBudget = 60_000;
const defaultSourceCharacterBudget = 8000;

/** Most similar modules that get a semantic boost; the rest of the similarity tail is noise. */
const semanticCandidateCount = 16;
/** Boost for the most similar module, scaled down for the others by their similarity. */
const semanticWeight = 8;

const stopWords: ReadonlySet<string> = new Set([
  'the',
  'and',
  'are',
  'which',
  'what',
  'where',
  'who',
  'how',
  'does',
  'that',
  'this',
  'with',
  'without',
  'from',
  'for',
  'any',
  'all',
  'have',
  'has',
  'there',
  'our',
  'into',
  'use',
  'uses',
  'used',
  'code',
  'codebase',
  'files',
  'file',
]);

/** Wording that asks for calls whose failures are handled, e.g. "which calls handle errors?". */
const positiveHandlingPattern = /\b(handl(e|es|ed|ing)|catch(es|ing)?)\b/;
/** Wording that asks for calls whose failures are not handled; wins over the positive pattern. */
const negativeHandlingPattern =
  /\b(unhandled|without|missing|lacks?|lacking|no|not|never|ignor\w*|swallow\w*|\w+n't)\b/;

/** Question keywords mapped to the structural facts they are about. */
const factSignals: ReadonlyArray<{
  readonly keywords: RegExp;
  readonly score: (
    module: ModuleFacts,
    cycleFiles: ReadonlySet<string>,
    normalizedQuestion: string,
  ) => number;
}> = [
  {
    keywords: /\b(api|apis|fetch\w*|request\w*|http|network|endpoint\w*|call\w*|axios)\b/,
    score: (module) => (module.apiCalls.length > 0 ? 5 : 0),
  },
  {
    keywords: /\b(error\w*|handl\w*|unhandled|catch\w*|fail\w*|reject\w*)\b/,
    score: (module, _cycleFiles, question): number => {
      const isAskingForHandled =
        positiveHandlingPattern.test(question) && !negativeHandlingPattern.test(question);
      return module.apiCalls.some((call) => call.isErrorHandled === isAskingForHandled) ? 5 : 0;
    },
  },
  {
    keywords: /\b(component\w*|render\w*|ui|jsx|view\w*)\b/,
    score: (module) => (module.components.length > 0 ? 3 : 0),
  },
  {
    keywords: /\bhooks?\b/,
    score: (module) => (module.hooks.length > 0 ? 3 : 0),
  },
  {
    keywords: /\b(unused|dead|orphan\w*)\b/,
    score: (module) => (module.unusedExports.length > 0 ? 4 : 0),
  },
  {
    keywords: /\b(circular|cycle\w*|cyclic)\b/,
    score: (module, cycleFiles) => (cycleFiles.has(module.filePath) ? 6 : 0),
  },
  {
    keywords: /\b(depend\w*|imported|importers|coupl\w*|central|hub\w*)\b/,
    score: (module) => Math.min(module.importedBy.length, 5),
  },
];

function tokenizeQuestion(question: string): ReadonlyArray<string> {
  return [
    ...new Set(
      question
        .toLowerCase()
        .split(/[^a-z0-9@/_-]+/)
        .filter((token) => token.length >= 3 && !stopWords.has(token)),
    ),
  ];
}

function searchableText(module: ModuleFacts): string {
  return [
    module.filePath,
    ...module.exports,
    ...module.components,
    ...module.hooks,
    ...module.packageImports,
    ...module.apiCalls.map((call) => call.callee),
  ]
    .join(' ')
    .toLowerCase();
}

/**
 * Boosts for the modules most similar to the question: up to {@link semanticWeight} for the most
 * similar one, proportionally less for the next ones, nothing outside the top candidates.
 */
function semanticBoosts(
  similarities: ReadonlyMap<string, number> | undefined,
): ReadonlyMap<string, number> {
  if (similarities === undefined) return new Map();
  const candidates = [...similarities]
    .filter(([, similarity]) => similarity > 0)
    .toSorted(([, left], [, right]) => right - left)
    .slice(0, semanticCandidateCount);
  const topSimilarity = candidates[0]?.[1] ?? 0;
  return new Map(
    candidates.map(([filePath, similarity]) => [
      filePath,
      Math.round((semanticWeight * similarity * 10) / topSimilarity) / 10,
    ]),
  );
}

/**
 * Scores every module's relevance to the question: literal term matches against
 * paths/names/packages, boosts for the structural facts the question is about and, with
 * `semanticSimilarities`, for the modules whose embedding is closest to the question.
 * Returns modules with a positive score, most relevant first.
 */
export function rankModulesForQuestion(
  question: string,
  index: CodebaseIndex,
  semanticSimilarities?: ReadonlyMap<string, number>,
): ReadonlyArray<{ readonly module: ModuleFacts; readonly score: number }> {
  const normalizedQuestion = question.toLowerCase();
  const tokens = tokenizeQuestion(question);
  const cycleFiles = new Set(index.circularDependencies.flat());
  const activeSignals = factSignals.filter((signal) => signal.keywords.test(normalizedQuestion));
  const boosts = semanticBoosts(semanticSimilarities);

  return index.modules
    .map((module) => {
      const text = searchableText(module);
      const termScore = tokens.reduce((total, token) => total + (text.includes(token) ? 2 : 0), 0);
      const factScore = activeSignals.reduce(
        (total, signal) => total + signal.score(module, cycleFiles, normalizedQuestion),
        0,
      );
      return { module, score: termScore + factScore + (boosts.get(module.filePath) ?? 0) };
    })
    .filter((entry) => entry.score > 0)
    .toSorted(
      (left, right) =>
        right.score - left.score || left.module.filePath.localeCompare(right.module.filePath),
    );
}

function formatList(values: ReadonlyArray<string>): string {
  return values.length === 0 ? '-' : values.join(', ');
}

/** One compact line of facts per module, e.g. `src/a.tsx (40 lines) | components: A | ...`. */
export function formatModuleFacts(module: ModuleFacts): string {
  const apiCalls = module.apiCalls.map((call) => {
    const handled = call.isErrorHandled ? 'handled' : 'UNHANDLED';
    const location = call.enclosingFunction === undefined ? '' : ` in ${call.enclosingFunction}`;
    return `${call.callee}@L${call.line.toString()} (${handled}${location})`;
  });

  return [
    `${module.filePath} (${module.lineCount.toString()} lines)`,
    `exports: ${formatList(module.exports)}`,
    `components: ${formatList(module.components)}`,
    `hooks: ${formatList(module.hooks)}`,
    `apiCalls: ${formatList(apiCalls)}`,
    `imports: ${formatList(module.internalImports)}`,
    `packages: ${formatList(module.packageImports)}`,
    `importedBy: ${formatList(module.importedBy)}`,
    `unusedExports: ${formatList(module.unusedExports)}`,
  ].join(' | ');
}

/** Leading lines that fit in `characterBudget`, counting one newline per line. */
function takeWithinBudget(
  lines: ReadonlyArray<string>,
  characterBudget: number,
): ReadonlyArray<string> {
  const taken: Array<string> = [];
  let usedCharacters = 0;
  for (const line of lines) {
    if (usedCharacters + line.length > characterBudget) break;
    taken.push(line);
    usedCharacters += line.length + 1;
  }
  return taken;
}

function formatIndex(
  index: CodebaseIndex,
  rankedModules: ReadonlyArray<ModuleFacts>,
  characterBudget: number,
): string {
  const rankedPaths = new Set(rankedModules.map((module) => module.filePath));
  const orderedModules = [
    ...rankedModules,
    ...index.modules.filter((module) => !rankedPaths.has(module.filePath)),
  ];

  const moduleLines = takeWithinBudget(
    orderedModules.map((module) => formatModuleFacts(module)),
    characterBudget,
  );
  const usedCharacters = moduleLines.reduce((total, line) => total + line.length + 1, 0);
  const cycleLines = takeWithinBudget(
    index.circularDependencies.map((cycle) => cycle.join(' → ')),
    characterBudget - usedCharacters,
  );

  const lines = [...moduleLines];
  const omittedModuleCount = orderedModules.length - moduleLines.length;
  if (omittedModuleCount > 0) {
    lines.push(`… ${omittedModuleCount.toString()} less relevant module(s) omitted for brevity`);
  }

  lines.push('', 'Circular dependencies:');
  if (index.circularDependencies.length === 0) lines.push('none');
  lines.push(...cycleLines);
  const omittedCycleCount = index.circularDependencies.length - cycleLines.length;
  if (omittedCycleCount > 0) {
    lines.push(`… ${omittedCycleCount.toString()} more cycle(s) omitted for brevity`);
  }

  return lines.join('\n');
}

function formatSource(filePath: string, content: string, characterBudget: number): string {
  const numbered = content
    .split('\n')
    .map((line, index) => `${(index + 1).toString().padStart(4, ' ')}  ${line}`)
    .join('\n');
  const truncated =
    numbered.length > characterBudget
      ? `${numbered.slice(0, characterBudget)}\n… (truncated)`
      : numbered;
  return `### ${filePath}\n\`\`\`\n${truncated}\n\`\`\``;
}

const systemPrompt = `You answer questions about a codebase for a senior engineer.
You are given a STRUCTURAL INDEX computed deterministically from the AST and import graph
(treat it as ground truth), plus the source of the most relevant files.
Rules:
- Base every claim on the index or the provided source; never invent files, symbols, or lines.
- Prefer the index's precomputed facts (e.g. apiCalls marked UNHANDLED) over guessing from names.
- UNHANDLED means the failure is not handled inside the enclosing function; a caller may still
  handle it. Mention this when it matters, and check importedBy/source before claiming otherwise.
- If the provided context is insufficient to answer fully, say so explicitly and lower the confidence.
- Reference files by their exact path as it appears in the index.
Respond with JSON only:
{"answer": "<concise markdown answer>", "references": [{"filePath": "<path>", "line": <number, optional>, "reason": "<why>"}], "confidence": "high" | "medium" | "low"}`;

function toConfidence(value: unknown): QueryConfidence {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'low';
}

function toReferences(
  value: unknown,
  knownFiles: ReadonlySet<string>,
): { readonly references: ReadonlyArray<QueryReference>; readonly droppedCount: number } {
  if (!Array.isArray(value)) return { references: [], droppedCount: 0 };

  const references: Array<QueryReference> = [];
  let droppedCount = 0;
  for (const element of value as ReadonlyArray<unknown>) {
    if (typeof element !== 'object' || element === null) {
      droppedCount += 1;
      continue;
    }
    const entry = element as RawQueryReference;
    const filePath =
      typeof entry.filePath === 'string' ? entry.filePath.replace(/^\.\//, '') : undefined;
    if (filePath === undefined || !knownFiles.has(filePath)) {
      droppedCount += 1;
      continue;
    }
    const line =
      typeof entry.line === 'number' && Number.isInteger(entry.line) && entry.line > 0
        ? entry.line
        : undefined;
    references.push({
      filePath,
      reason: typeof entry.reason === 'string' ? entry.reason : '',
      ...(line === undefined ? {} : { line }),
    });
  }
  return { references, droppedCount };
}

/**
 * An audit context over the project's source files (respecting `ignore` from the config),
 * for building the {@link CodebaseIndex} a question is answered from.
 */
export async function createCodebaseQueryContext(
  projectRoot: string,
): Promise<FileSystemAuditContext> {
  const config = await loadConfig(projectRoot);
  const files = await fastGlob(['**/*.{ts,tsx,js,jsx,mjs,cjs}', 'tsconfig.json', '.gitignore'], {
    cwd: projectRoot,
    ignore: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.git/**',
      '**/coverage/**',
      ...(config.ignore ?? []),
    ],
    dot: true,
  });
  return new FileSystemAuditContext(projectRoot, files, undefined, undefined, projectRoot, config);
}

/**
 * Answers a natural-language question about the codebase by grounding an AI in the
 * structural index (facts for every module) and the source of the most relevant files.
 * References the AI cites are validated against the index; unknown files are dropped.
 */
export async function answerCodebaseQuestion(
  question: string,
  index: CodebaseIndex,
  aiService: AiService,
  readFile: (filePath: string) => Promise<string>,
  options: CodebaseQueryOptions = {},
): Promise<QueryAnswer> {
  const maxSourceFiles = options.maxSourceFiles ?? defaultMaxSourceFiles;
  const rankedModules = rankModulesForQuestion(question, index, options.semanticSimilarities).map(
    (entry) => entry.module,
  );

  const sources: Array<string> = [];
  const inspectedFiles: Array<string> = [];
  for (const module of rankedModules.slice(0, maxSourceFiles)) {
    try {
      const content = await readFile(module.filePath);
      sources.push(
        formatSource(
          module.filePath,
          content,
          options.sourceCharacterBudget ?? defaultSourceCharacterBudget,
        ),
      );
      inspectedFiles.push(module.filePath);
    } catch {
      // Unreadable file: the index line still describes it.
    }
  }

  const prompt = `QUESTION: ${question}

STRUCTURAL INDEX (${index.modules.length.toString()} modules, most relevant first):
${formatIndex(index, rankedModules, options.indexCharacterBudget ?? defaultIndexCharacterBudget)}

SOURCE OF THE MOST RELEVANT FILES:
${sources.length === 0 ? '(none matched the question)' : sources.join('\n\n')}`;

  const rawResponse = await aiService.generate(prompt, systemPrompt);

  let parsed: RawQueryResponse;
  try {
    parsed = parseAiResponse<RawQueryResponse>(rawResponse);
  } catch {
    // Not JSON: still surface the text, but without verifiable references.
    return {
      question,
      answer: rawResponse.trim(),
      references: [],
      confidence: 'low',
      droppedReferenceCount: 0,
      inspectedFiles,
    };
  }

  const knownFiles = new Set(index.modules.map((module) => module.filePath));
  const { references, droppedCount } = toReferences(parsed.references, knownFiles);

  return {
    question,
    answer: typeof parsed.answer === 'string' ? parsed.answer.trim() : '',
    references,
    confidence: toConfidence(parsed.confidence),
    droppedReferenceCount: droppedCount,
    inspectedFiles,
  };
}

/** Renders an answer as Markdown (for the terminal or `--output`). */
export function formatQueryAnswerAsMarkdown(result: QueryAnswer): string {
  const lines: Array<string> = [
    `## ${result.question}`,
    '',
    result.answer === '' ? '_No answer returned._' : result.answer,
    '',
    `**Confidence:** ${result.confidence}`,
  ];

  if (result.references.length > 0) {
    lines.push('', '**References:**');
    for (const reference of result.references) {
      const location =
        reference.line === undefined
          ? reference.filePath
          : `${reference.filePath}:${reference.line.toString()}`;
      const reason = reference.reason === '' ? '' : ` — ${reference.reason}`;
      lines.push(`- \`${location}\`${reason}`);
    }
  }

  if (result.droppedReferenceCount > 0) {
    lines.push(
      '',
      `_${result.droppedReferenceCount.toString()} reference(s) to unknown files were dropped._`,
    );
  }

  return `${lines.join('\n')}\n`;
}
