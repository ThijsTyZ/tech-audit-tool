import { type IacFinding, isSecretName, isUnpinnedImage } from './containerIacRules';

/** A physical line of an instruction, after its continuation backslash is removed. */
interface InstructionSegment {
  readonly text: string;
  readonly line: number;
}

/** A Dockerfile instruction with its arguments joined across line continuations. */
export interface DockerInstruction {
  readonly keyword: string;
  readonly arguments: string;
  readonly line: number;
  /** The physical lines the instruction spans, to locate a token within it. */
  readonly segments: ReadonlyArray<InstructionSegment>;
}

/** A build stage: its `FROM`, the stage it builds on (if any) and its instructions. */
interface BuildStage {
  readonly from: DockerInstruction;
  readonly image: string;
  readonly parent: BuildStage | undefined;
  readonly instructions: ReadonlyArray<DockerInstruction>;
}

/**
 * Whether a path names a Dockerfile: `Dockerfile`, `Dockerfile.prod` or `api.dockerfile`, but
 * not a per-Dockerfile ignore file such as `Dockerfile.dockerignore`.
 */
export function isDockerfilePath(filePath: string): boolean {
  const baseName = filePath.split(/[/\\]/u).at(-1)?.toLowerCase() ?? '';
  if (baseName.endsWith('.dockerignore')) return false;
  return (
    baseName === 'dockerfile' ||
    baseName.startsWith('dockerfile.') ||
    baseName.endsWith('.dockerfile')
  );
}

/**
 * Splits arguments into words like the Dockerfile parser: whitespace separates words, quotes
 * (with backslash escapes inside double quotes) group text, and a word may mix quoted and
 * bare parts. Quotes are kept, so a value can still be told quoted or not.
 */
export function splitWords(text: string): ReadonlyArray<string> {
  const words: Array<string> = [];
  let current = '';
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? '';
    if (quote === undefined && /\s/u.test(character)) {
      if (current !== '') words.push(current);
      current = '';
      continue;
    }
    current += character;
    if (character === '\\' && quote !== "'") {
      current += text[index + 1] ?? '';
      index += 1;
    } else if (quote === undefined && (character === '"' || character === "'")) {
      quote = character;
    } else if (character === quote) {
      quote = undefined;
    }
  }
  if (current !== '') words.push(current);
  return words;
}

/** Instructions that accept heredocs (BuildKit). */
const heredocKeywords = new Set(['RUN', 'COPY', 'ADD']);

/**
 * The heredocs an instruction opens, such as `<<EOF` or `<<-"END"`, in order. Only unquoted
 * whole words of a shell-form RUN, COPY or ADD count; a quoted `<<EOF` in an ENV value or an
 * echo argument opens none.
 */
function heredocDelimiters(
  keyword: string,
  instructionArguments: string,
): ReadonlyArray<{ readonly delimiter: string; readonly isIndented: boolean }> {
  if (!heredocKeywords.has(keyword) || instructionArguments.startsWith('[')) return [];
  return splitWords(instructionArguments).flatMap((word) => {
    const match = /^<<(?<dash>-?)(?<quote>["']?)(?<delimiter>[A-Za-z_]\w*)\k<quote>$/u.exec(word);
    return match?.groups === undefined
      ? []
      : [{ delimiter: match.groups['delimiter'] ?? '', isIndented: match.groups['dash'] === '-' }];
  });
}

/**
 * The index of the first line after the heredoc bodies an instruction opens, from
 * `startIndex`. A heredoc without its terminator is not one: nothing is skipped then.
 */
function skipHeredocs(
  lines: ReadonlyArray<string>,
  startIndex: number,
  delimiters: ReturnType<typeof heredocDelimiters>,
): number {
  let index = startIndex;
  for (const { delimiter, isIndented } of delimiters) {
    let end = index;
    let isTerminated = false;
    while (end < lines.length && !isTerminated) {
      const bodyLine = lines[end] ?? '';
      end += 1;
      isTerminated = (isIndented ? bodyLine.trim() : bodyLine.trimEnd()) === delimiter;
    }
    if (!isTerminated) return startIndex;
    index = end;
  }
  return index;
}

/** The instructions of a Dockerfile, skipping comments and blank lines. */
export function parseDockerfile(content: string): ReadonlyArray<DockerInstruction> {
  const instructions: Array<DockerInstruction> = [];
  const lines = content.split(/\r?\n/u);
  let index = 0;
  while (index < lines.length) {
    const first = (lines[index] ?? '').trim();
    index += 1;
    if (first === '' || first.startsWith('#')) continue;
    const segments: Array<InstructionSegment> = [{ text: first, line: index }];
    // A trailing backslash continues the instruction; comment lines inside it are dropped
    // and keep it going.
    let isContinued = first.endsWith('\\');
    while (isContinued && index < lines.length) {
      const last = segments.pop();
      if (last !== undefined) {
        segments.push({ ...last, text: last.text.replace(/\\$/u, '').trimEnd() });
      }
      const next = (lines[index] ?? '').trim();
      index += 1;
      if (next.startsWith('#')) continue;
      segments.push({ text: next, line: index });
      isContinued = next.endsWith('\\');
    }
    const text = segments
      .map((segment) => segment.text)
      .join(' ')
      .trim();
    const spaceIndex = text.search(/\s/u);
    const keyword = (spaceIndex === -1 ? text : text.slice(0, spaceIndex)).toUpperCase();
    const instructionArguments = spaceIndex === -1 ? '' : text.slice(spaceIndex + 1).trim();
    // A heredoc body (`RUN <<EOF` ... `EOF`) is the instruction's payload, not instructions.
    index = skipHeredocs(lines, index, heredocDelimiters(keyword, instructionArguments));
    instructions.push({
      keyword,
      arguments: instructionArguments,
      line: segments[0]?.line ?? index,
      segments,
    });
  }
  return instructions;
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/**
 * The physical line holding `token` as a whole word (a name followed by `=`, whitespace or
 * the line end), else the instruction's first line.
 */
function lineOfToken(instruction: DockerInstruction, token: string): number {
  const pattern = new RegExp(String.raw`(?<![^\s])${escapeRegExp(token)}(?![^\s=])`, 'u');
  return (
    instruction.segments.find((segment) => pattern.test(segment.text))?.line ?? instruction.line
  );
}

/** The image of a `FROM` instruction and its stage name, skipping `--platform=...` flags. */
function readFrom(instructionArguments: string): { image: string; stageName?: string } {
  const tokens = instructionArguments.split(/\s+/u).filter((token) => !token.startsWith('--'));
  const image = tokens[0] ?? '';
  const asIndex = tokens.findIndex((token) => token.toLowerCase() === 'as');
  const stageName = asIndex === -1 ? undefined : tokens[asIndex + 1]?.toLowerCase();
  return stageName === undefined ? { image } : { image, stageName };
}

/** The build stages, each linked to the earlier stage it builds on. */
function splitStages(instructions: ReadonlyArray<DockerInstruction>): ReadonlyArray<BuildStage> {
  const stages: Array<BuildStage> = [];
  const stagesByName = new Map<string, BuildStage>();
  let current:
    { from: DockerInstruction; image: string; stageName: string | undefined } | undefined;
  let body: Array<DockerInstruction> = [];
  const close = (): void => {
    if (current === undefined) return;
    const stage: BuildStage = {
      from: current.from,
      image: current.image,
      parent: stagesByName.get(current.image.toLowerCase()),
      instructions: body,
    };
    stages.push(stage);
    if (current.stageName !== undefined) stagesByName.set(current.stageName, stage);
  };
  for (const instruction of instructions) {
    if (instruction.keyword !== 'FROM') {
      body.push(instruction);
      continue;
    }
    close();
    const { image, stageName } = readFrom(instruction.arguments);
    current = { from: instruction, image, stageName };
    body = [];
  }
  close();
  return stages;
}

/** The legacy `ENV KEY value` form: a first word without `=`. */
function isLegacyEnvironmentSyntax(words: ReadonlyArray<string>): boolean {
  return !(words[0] ?? '').includes('=');
}

/** The `KEY=value` or `KEY value` pairs of an `ENV` or `ARG` instruction. */
function readAssignments(
  keyword: string,
  instructionArguments: string,
): ReadonlyArray<{ name: string; value: string | undefined }> {
  const words = splitWords(instructionArguments);
  if (keyword === 'ENV' && isLegacyEnvironmentSyntax(words)) {
    const spaceIndex = instructionArguments.search(/\s/u);
    if (spaceIndex === -1) return [{ name: instructionArguments, value: undefined }];
    return [
      {
        name: instructionArguments.slice(0, spaceIndex),
        value: instructionArguments.slice(spaceIndex + 1).trim(),
      },
    ];
  }
  // `ENV A=1 B=2` and `ARG A B=default`: every word is one name, with an optional value.
  return words.map((word) => {
    const equalsIndex = word.indexOf('=');
    return equalsIndex === -1
      ? { name: word, value: undefined }
      : { name: word.slice(0, equalsIndex), value: word.slice(equalsIndex + 1) };
  });
}

function isLiteralValue(value: string | undefined): value is string {
  if (value === undefined) return false;
  const unquoted = value.replaceAll(/^["']|["']$/gu, '');
  return unquoted !== '' && !unquoted.startsWith('$');
}

function findDockerSecrets(instructions: ReadonlyArray<DockerInstruction>): Array<IacFinding> {
  const findings: Array<IacFinding> = [];
  for (const instruction of instructions) {
    if (instruction.keyword !== 'ENV' && instruction.keyword !== 'ARG') continue;
    for (const { name, value } of readAssignments(instruction.keyword, instruction.arguments)) {
      if (!isSecretName(name)) continue;
      const isHardcoded = isLiteralValue(value);
      findings.push({
        severity: isHardcoded ? 'high' : 'medium',
        message: isHardcoded
          ? `Dockerfile hardcodes a secret in ${instruction.keyword} ${name}`
          : `Dockerfile passes a secret through ${instruction.keyword} ${name}`,
        line: lineOfToken(instruction, name),
        recommendation:
          'ENV and ARG values are stored in the image history. Use a BuildKit secret mount (`RUN --mount=type=secret`) at build time and inject runtime secrets from the orchestrator.',
      });
    }
  }
  return findings;
}

function findUnpinnedBaseImages(stages: ReadonlyArray<BuildStage>): Array<IacFinding> {
  const findings: Array<IacFinding> = [];
  for (const stage of stages) {
    const { image } = stage;
    // `scratch`, an earlier stage and an image chosen by a build argument have no tag to pin.
    const isUnpinnable =
      stage.parent !== undefined || image.toLowerCase() === 'scratch' || image.includes('$');
    if (isUnpinnable || !isUnpinnedImage(image)) continue;
    findings.push({
      severity: 'medium',
      message: `Dockerfile base image is not pinned: ${image}`,
      line: lineOfToken(stage.from, image),
      recommendation:
        'Pin the base image to a version tag, or better a digest (`node:22.11-alpine@sha256:...`), so builds are reproducible.',
    });
  }
  return findings;
}

/** The last instruction of a keyword that applies to a stage, following its parent stages. */
function inherited(stage: BuildStage | undefined, keyword: string): DockerInstruction | undefined {
  for (let current = stage; current !== undefined; current = current.parent) {
    const own = current.instructions.findLast((instruction) => instruction.keyword === keyword);
    if (own !== undefined) return own;
  }
  return undefined;
}

/**
 * Findings for one Dockerfile's instructions; `.dockerignore` is checked by the aspect. The
 * runtime user and health check are those of the final stage, including what it inherits
 * from an earlier stage it is built `FROM`.
 */
export function analyzeDockerfile(content: string): ReadonlyArray<IacFinding> {
  const instructions = parseDockerfile(content);
  const stages = splitStages(instructions);
  const findings = [...findUnpinnedBaseImages(stages), ...findDockerSecrets(instructions)];
  const finalStage = stages.at(-1);
  if (finalStage === undefined) return findings;

  const user = inherited(finalStage, 'USER');
  const username = user?.arguments.split(':', 1)[0]?.trim().toLowerCase();
  // No USER anywhere in the chain leaves the base image's default, normally root.
  if ([undefined, 'root', '0'].includes(username)) {
    findings.push({
      severity: 'medium',
      message: 'Dockerfile final stage runs as root',
      line: user?.line ?? finalStage.from.line,
      recommendation:
        'End the final stage with a `USER` instruction for an unprivileged user; a USER in an unrelated build stage does not carry over.',
    });
  }
  if (inherited(finalStage, 'HEALTHCHECK') === undefined) {
    findings.push({
      severity: 'low',
      message: 'Dockerfile has no HEALTHCHECK',
      recommendation:
        'Add a `HEALTHCHECK` to the final stage (or `HEALTHCHECK NONE` when the orchestrator probes the container) so unhealthy containers are noticed.',
    });
  }
  return findings;
}
