import { type Document, LineCounter, isMap, isSeq, parseAllDocuments } from 'yaml';

import { type Severity } from '../../types';

/** One problem found in a Dockerfile, Kubernetes manifest or Terraform file. */
export interface IacFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line, when the problem sits on one. */
  readonly line?: number | undefined;
  readonly recommendation: string;
}

/** A setting name that holds a credential, such as `DB_PASSWORD` or `api_key`. */
const secretNamePattern =
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)/iu;

/** Names that point at a credential rather than holding one, such as `TOKEN_FILE`. */
const secretReferenceSuffixPattern = /_(?:file|path|dir|url|endpoint|name)$/iu;

function isSecretName(name: string): boolean {
  return secretNamePattern.test(name) && !secretReferenceSuffixPattern.test(name);
}

// ---------------------------------------------------------------------------------------------
// Dockerfile
// ---------------------------------------------------------------------------------------------

/** A Dockerfile instruction with its arguments joined across line continuations. */
interface DockerInstruction {
  readonly keyword: string;
  readonly arguments: string;
  readonly line: number;
}

/** Whether a path names a Dockerfile: `Dockerfile`, `Dockerfile.prod` or `api.dockerfile`. */
export function isDockerfilePath(filePath: string): boolean {
  const baseName = filePath.split(/[/\\]/u).at(-1)?.toLowerCase() ?? '';
  return (
    baseName === 'dockerfile' ||
    baseName.startsWith('dockerfile.') ||
    baseName.endsWith('.dockerfile')
  );
}

/** The instructions of a Dockerfile, skipping comments and blank lines. */
export function parseDockerfile(content: string): ReadonlyArray<DockerInstruction> {
  const instructions: Array<DockerInstruction> = [];
  const lines = content.split(/\r?\n/u);
  let index = 0;
  while (index < lines.length) {
    const startLine = index + 1;
    const first = (lines[index] ?? '').trim();
    index += 1;
    if (first === '' || first.startsWith('#')) continue;
    const parts = [first];
    // A trailing backslash continues the instruction; comment lines inside it are dropped
    // and keep it going.
    let isContinued = first.endsWith('\\');
    while (isContinued && index < lines.length) {
      parts[parts.length - 1] = (parts.at(-1) ?? '').replace(/\\$/u, '').trimEnd();
      const next = (lines[index] ?? '').trim();
      index += 1;
      if (next.startsWith('#')) continue;
      parts.push(next);
      isContinued = next.endsWith('\\');
    }
    const text = parts.join(' ').trim();
    const spaceIndex = text.search(/\s/u);
    const keyword = (spaceIndex === -1 ? text : text.slice(0, spaceIndex)).toUpperCase();
    const instructionArguments = spaceIndex === -1 ? '' : text.slice(spaceIndex + 1).trim();
    instructions.push({ keyword, arguments: instructionArguments, line: startLine });
  }
  return instructions;
}

/** The image of a `FROM` instruction and its stage name, skipping `--platform=...` flags. */
function readFrom(instructionArguments: string): { image: string; stageName?: string } {
  const tokens = instructionArguments.split(/\s+/u).filter((token) => !token.startsWith('--'));
  const image = tokens[0] ?? '';
  const asIndex = tokens.findIndex((token) => token.toLowerCase() === 'as');
  const stageName = asIndex === -1 ? undefined : tokens[asIndex + 1]?.toLowerCase();
  return stageName === undefined ? { image } : { image, stageName };
}

/**
 * Whether an image reference carries no tag or digest, or the moving `latest` tag. A port in
 * the registry host (`registry:5000/app`) is not a tag.
 */
export function isUnpinnedImage(image: string): boolean {
  if (image.includes('@')) return false;
  const lastSegment = image.split('/').at(-1) ?? image;
  const tagIndex = lastSegment.lastIndexOf(':');
  if (tagIndex === -1) return true;
  return lastSegment.slice(tagIndex + 1).toLowerCase() === 'latest';
}

/** The `KEY=value` or `KEY value` pairs of an `ENV` or `ARG` instruction. */
function readAssignments(
  keyword: string,
  instructionArguments: string,
): ReadonlyArray<{ name: string; value: string | undefined }> {
  if (!instructionArguments.includes('=')) {
    // Legacy `ENV KEY value` or a bare `ARG KEY`.
    const [name = '', ...rest] = instructionArguments.split(/\s+/u);
    const value = rest.join(' ');
    return [{ name, value: keyword === 'ENV' && value !== '' ? value : undefined }];
  }
  return [
    ...instructionArguments.matchAll(/(?<name>[\w.-]+)(?:=(?<value>"[^"]*"|'[^']*'|\S*))?/gu),
  ].map((match) => ({ name: match.groups?.['name'] ?? '', value: match.groups?.['value'] }));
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
        line: instruction.line,
        recommendation:
          'ENV and ARG values are stored in the image history. Use a BuildKit secret mount (`RUN --mount=type=secret`) at build time and inject runtime secrets from the orchestrator.',
      });
    }
  }
  return findings;
}

/** Findings for one Dockerfile's instructions; `.dockerignore` is checked by the aspect. */
export function analyzeDockerfile(content: string): ReadonlyArray<IacFinding> {
  const instructions = parseDockerfile(content);
  const findings: Array<IacFinding> = [];
  const stageNames = new Set<string>();
  let finalStageStart = 0;
  for (const [index, instruction] of instructions.entries()) {
    if (instruction.keyword !== 'FROM') continue;
    finalStageStart = index;
    const { image, stageName } = readFrom(instruction.arguments);
    const isStageReference = stageNames.has(image.toLowerCase());
    if (stageName !== undefined) stageNames.add(stageName);
    // `scratch`, an earlier stage and an image chosen by a build argument have no tag to pin.
    if (isStageReference || image.toLowerCase() === 'scratch' || image.includes('$')) continue;
    if (isUnpinnedImage(image)) {
      findings.push({
        severity: 'medium',
        message: `Dockerfile base image is not pinned: ${image}`,
        line: instruction.line,
        recommendation:
          'Pin the base image to a version tag, or better a digest (`node:22.11-alpine@sha256:...`), so builds are reproducible.',
      });
    }
  }
  findings.push(...findDockerSecrets(instructions));
  if (instructions.length === 0) return findings;

  const finalStage = instructions.slice(finalStageStart);
  const lastUser = finalStage.findLast((instruction) => instruction.keyword === 'USER');
  const hasUserElsewhere = instructions.some((instruction) => instruction.keyword === 'USER');
  const lastUsername = lastUser?.arguments.split(':', 1)[0]?.trim().toLowerCase();
  // A Dockerfile without any USER is reported by the infrastructure aspect.
  if (
    lastUsername === 'root' ||
    lastUsername === '0' ||
    (lastUser === undefined && hasUserElsewhere)
  ) {
    findings.push({
      severity: 'medium',
      message: 'Dockerfile final stage runs as root',
      line: lastUser?.line ?? instructions[finalStageStart]?.line,
      recommendation:
        'End the final stage with a `USER` instruction for an unprivileged user; a USER in a build stage does not carry over.',
    });
  }
  if (!instructions.some((instruction) => instruction.keyword === 'HEALTHCHECK')) {
    findings.push({
      severity: 'low',
      message: 'Dockerfile has no HEALTHCHECK',
      recommendation:
        'Add a `HEALTHCHECK` (or `HEALTHCHECK NONE` when the orchestrator probes the container) so unhealthy containers are noticed.',
    });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Kubernetes
// ---------------------------------------------------------------------------------------------

/** Where the pod spec sits for each workload kind. */
const podSpecPaths: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ['pod', ['spec']],
  ['deployment', ['spec', 'template', 'spec']],
  ['statefulset', ['spec', 'template', 'spec']],
  ['daemonset', ['spec', 'template', 'spec']],
  ['replicaset', ['spec', 'template', 'spec']],
  ['replicationcontroller', ['spec', 'template', 'spec']],
  ['job', ['spec', 'template', 'spec']],
  ['cronjob', ['spec', 'jobTemplate', 'spec', 'template', 'spec']],
]);

/** Whether YAML text looks like a Kubernetes manifest (and not a Helm template). */
export function looksLikeKubernetesManifest(content: string): boolean {
  return /^apiVersion:/mu.test(content) && /^kind:/mu.test(content) && !content.includes('{{');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The 1-based line of the node at `path`, else of the nearest ancestor that exists. */
function lineOf(
  document: Document,
  lineCounter: LineCounter,
  path: ReadonlyArray<string | number>,
): number | undefined {
  for (let length = path.length; length >= 0; length -= 1) {
    const node: unknown = document.getIn(path.slice(0, length), true);
    if (isRecord(node) && Array.isArray(node['range'])) {
      const [start] = node['range'] as ReadonlyArray<number>;
      if (start !== undefined) return lineCounter.linePos(start).line;
    }
  }
  return undefined;
}

function analyzeContainer(
  container: Readonly<Record<string, unknown>>,
  locate: (path: ReadonlyArray<string>) => number | undefined,
  isInitContainer: boolean,
): Array<IacFinding> {
  const findings: Array<IacFinding> = [];
  const name = typeof container['name'] === 'string' ? container['name'] : 'unnamed';
  const image = container['image'];
  if (typeof image === 'string' && isUnpinnedImage(image)) {
    findings.push({
      severity: 'medium',
      message: `Kubernetes container "${name}" uses an unpinned image: ${image}`,
      line: locate(['image']),
      recommendation:
        'Use a fixed version tag or digest so every node runs the same image and rollbacks are possible.',
    });
  }
  const securityContext = container['securityContext'];
  if (isRecord(securityContext) && securityContext['privileged'] === true) {
    findings.push({
      severity: 'high',
      message: `Kubernetes container "${name}" runs privileged`,
      line: locate(['securityContext', 'privileged']),
      recommendation:
        'Drop `privileged: true`; grant only the specific capabilities the container needs.',
    });
  }
  const resources = container['resources'];
  const limits = isRecord(resources) ? resources['limits'] : undefined;
  if (!isInitContainer && !(isRecord(limits) && Object.keys(limits).length > 0)) {
    findings.push({
      severity: 'medium',
      message: `Kubernetes container "${name}" has no resource limits`,
      line: locate([]),
      recommendation:
        'Set `resources.limits` (at least memory) and requests so one container cannot starve the node.',
    });
  }
  return findings;
}

/** Findings for every workload in a (multi-document) Kubernetes manifest. */
export function analyzeKubernetesManifest(content: string): ReadonlyArray<IacFinding> {
  const lineCounter = new LineCounter();
  let parsed: ReturnType<typeof parseAllDocuments>;
  try {
    parsed = parseAllDocuments(content, { lineCounter });
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const documents: ReadonlyArray<Document> = parsed;
  const findings: Array<IacFinding> = [];
  for (const document of documents) {
    if (document.errors.length > 0 || !isMap(document.contents)) continue;
    const kind = document.get('kind');
    const podSpecPath = typeof kind === 'string' ? podSpecPaths.get(kind.toLowerCase()) : undefined;
    if (podSpecPath === undefined) continue;
    for (const listName of ['containers', 'initContainers']) {
      const listPath = [...podSpecPath, listName];
      const list: unknown = document.getIn(listPath);
      if (!isSeq(list)) continue;
      for (const [index, item] of list.items.entries()) {
        const container: unknown = isMap(item) ? item.toJSON() : undefined;
        if (!isRecord(container)) continue;
        const locate = (path: ReadonlyArray<string>): number | undefined =>
          lineOf(document, lineCounter, [...listPath, index, ...path]);
        findings.push(...analyzeContainer(container, locate, listName === 'initContainers'));
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Terraform
// ---------------------------------------------------------------------------------------------

/** An attribute assigned a quoted literal, such as a password set to a fixed string. */
const terraformLiteralAttributePattern = /^\s*(?<name>[\w-]+)\s*=\s*"(?<value>[^"]*)"/u;

/** A CIDR that opens a rule to every address. */
const openCidrPattern = /"(?:0\.0\.0\.0\/0|::\/0)"/u;

/** Ports anyone may reach on purpose: HTTP and HTTPS. */
const publicPorts = new Set([80, 443]);

/** The header line index of the block that encloses `lineIndex` (brace depth). */
function enclosingBlockStart(lines: ReadonlyArray<string>, lineIndex: number): number | undefined {
  let depth = 0;
  for (let index = lineIndex; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    // The match line's own braces belong to it, not to an enclosing block.
    if (index !== lineIndex) {
      depth += (line.match(/\}/gu) ?? []).length;
      depth -= (line.match(/\{/gu) ?? []).length;
      if (depth < 0) return index;
    }
  }
  return undefined;
}

/** The text of the block whose header is at `startIndex`, up to its closing brace. */
function blockText(lines: ReadonlyArray<string>, startIndex: number): string {
  let depth = 0;
  const collected: Array<string> = [];
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    collected.push(line);
    depth += (line.match(/\{/gu) ?? []).length - (line.match(/\}/gu) ?? []).length;
    if (depth <= 0 && index > startIndex) break;
  }
  return collected.join('\n');
}

function readPort(block: string, name: string): number | undefined {
  const match = new RegExp(String.raw`^[ \t]*${name}[ \t]*=[ \t]*(?<port>\d+)`, 'mu').exec(block);
  const port = match?.groups?.['port'];
  return port === undefined ? undefined : Number(port);
}

/** Whether a block that allows a world-open CIDR is an ingress rule on a non-web port. */
function isOpenIngress(header: string, block: string): boolean {
  const isIngress =
    /^\s*ingress\s*\{/u.test(header) ||
    /resource\s+"aws_vpc_security_group_ingress_rule"/u.test(header) ||
    (/resource\s+"aws_security_group_rule"/u.test(header) &&
      /^[ \t]*type[ \t]*=[ \t]*"ingress"/mu.test(block));
  if (!isIngress) return false;
  const fromPort = readPort(block, 'from_port');
  const toPort = readPort(block, 'to_port') ?? fromPort;
  return !(fromPort !== undefined && fromPort === toPort && publicPorts.has(fromPort));
}

/** Findings for hardcoded secrets and world-open ingress rules in one Terraform file. */
export function analyzeTerraform(content: string): ReadonlyArray<IacFinding> {
  const lines = content.split(/\r?\n/u);
  const findings: Array<IacFinding> = [];
  for (const [index, line] of lines.entries()) {
    const attribute = terraformLiteralAttributePattern.exec(line)?.groups;
    const name = attribute?.['name'];
    const value = attribute?.['value'];
    const isHardcodedSecret =
      name !== undefined &&
      value !== undefined &&
      isSecretName(name) &&
      value !== '' &&
      !value.includes('${');
    if (isHardcodedSecret) {
      findings.push({
        severity: 'high',
        message: `Terraform hardcodes a secret in "${name}"`,
        line: index + 1,
        recommendation:
          'Read the value from a sensitive variable, a secrets manager data source or the environment instead of committing it.',
      });
    }
    if (!line.includes('cidr') || !openCidrPattern.test(line)) continue;
    const blockStart = enclosingBlockStart(lines, index);
    if (blockStart === undefined) continue;
    const header = lines[blockStart] ?? '';
    if (isOpenIngress(header, blockText(lines, blockStart))) {
      findings.push({
        severity: 'high',
        message: 'Terraform security group allows ingress from anywhere (0.0.0.0/0)',
        line: index + 1,
        recommendation:
          'Restrict the CIDR to known ranges (a VPN, a bastion or the load balancer) instead of the whole internet.',
      });
    }
  }
  return findings;
}
