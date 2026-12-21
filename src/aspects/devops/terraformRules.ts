import { type IacFinding, isSecretName } from './containerIacRules';

/** The name of an attribute assignment that starts a line. */
const attributeStartPattern = /^\s*(?<name>[\w-]+)\s*=/u;

/** A CIDR that opens a rule to every address. */
const openCidrPattern = /"(?:0\.0\.0\.0\/0|::\/0)"/u;

/** An interpolation or directive in a string literal; `$${` and `%%{` are escaped text. */
const templatePattern = /(?<!\$)\$\{|(?<!%)%\{/u;

/** Ports anyone may reach on purpose: HTTP and HTTPS. */
const publicPorts = new Set([80, 443]);

/** Protocols whose rule is limited by its ports (`-1`/`all` ignore them). */
const portProtocols = new Set(['tcp', '6']);

/**
 * Blocks whose secret-named attributes are not credentials: data sources look secrets up by
 * id or name, and `token_validity_units` holds time units.
 */
const nonCredentialBlockPattern = /^\s*(?:data\s+"|token_validity_units\s*\{)/u;

/**
 * The text with `#`, `//` and `/* *\/` comments blanked, keeping quoted strings and line
 * breaks so line numbers stay the same.
 */
export function stripTerraformComments(content: string): string {
  let result = '';
  let index = 0;
  while (index < content.length) {
    const character = content[index] ?? '';
    if (character === '"') {
      let end = index + 1;
      while (end < content.length && content[end] !== '"' && content[end] !== '\n') {
        end += content[end] === '\\' ? 2 : 1;
      }
      result += content.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    const pair = content.slice(index, index + 2);
    if (character === '#' || pair === '//') {
      const lineEnd = content.indexOf('\n', index);
      index = lineEnd === -1 ? content.length : lineEnd;
      continue;
    }
    if (pair === '/*') {
      const close = content.indexOf('*/', index + 2);
      const end = close === -1 ? content.length : close + 2;
      result += content.slice(index, end).replaceAll(/[^\n]/gu, ' ');
      index = end;
      continue;
    }
    result += character;
    index += 1;
  }
  return result;
}

/** The file's lines, and the same lines with quoted string contents blanked for structure. */
interface TerraformLines {
  readonly text: ReadonlyArray<string>;
  readonly structure: ReadonlyArray<string>;
}

/** A line with the contents of its quoted strings blanked, so braces inside them don't count. */
function blankStrings(line: string): string {
  return line.replaceAll(/"(?:[^"\\]|\\.)*"/gu, (literal) => `"${' '.repeat(literal.length - 2)}"`);
}

function countOf(text: string, character: string): number {
  return text.split(character).length - 1;
}

/** The header line index of the block that encloses `lineIndex` (brace depth). */
function enclosingBlockStart(lines: TerraformLines, lineIndex: number): number | undefined {
  let depth = 0;
  for (let index = lineIndex - 1; index >= 0; index -= 1) {
    const line = lines.structure[index] ?? '';
    depth += countOf(line, '}') - countOf(line, '{');
    if (depth < 0) return index;
  }
  return undefined;
}

/** The header lines of every block around `lineIndex`, innermost first. */
function enclosingHeaders(lines: TerraformLines, lineIndex: number): ReadonlyArray<string> {
  const headers: Array<string> = [];
  for (
    let start = enclosingBlockStart(lines, lineIndex);
    start !== undefined;
    start = enclosingBlockStart(lines, start)
  ) {
    headers.push(lines.text[start] ?? '');
  }
  return headers;
}

/** `type.name` of the resource around `lineIndex`, so a message identifies it. */
function resourceAddress(lines: TerraformLines, lineIndex: number): string | undefined {
  for (const header of enclosingHeaders(lines, lineIndex)) {
    const match = /^\s*resource\s+"(?<type>[^"]+)"\s+"(?<name>[^"]+)"/u.exec(header);
    if (match?.groups !== undefined) {
      return `${match.groups['type'] ?? ''}.${match.groups['name'] ?? ''}`;
    }
  }
  return undefined;
}

/** The text of the block whose header is at `startIndex`, up to its closing brace. */
function blockText(lines: TerraformLines, startIndex: number): string {
  let depth = 0;
  const collected: Array<string> = [];
  for (let index = startIndex; index < lines.text.length; index += 1) {
    collected.push(lines.text[index] ?? '');
    const line = lines.structure[index] ?? '';
    depth += countOf(line, '{') - countOf(line, '}');
    if (depth <= 0) break;
  }
  return collected.join('\n');
}

/** A whole-number attribute written as a plain literal, else undefined. */
function readNumber(block: string, name: string): number | undefined {
  const match = new RegExp(String.raw`^[ \t]*${name}[ \t]*=[ \t]*(?<value>\d+)[ \t]*$`, 'mu').exec(
    block,
  );
  const value = match?.groups?.['value'];
  return value === undefined ? undefined : Number(value);
}

/**
 * A string attribute assigned exactly one literal (not an expression starting with one), with
 * its escapes (`\\`, `\"`) as written.
 */
function readLiteral(block: string, namePattern: string): string | undefined {
  return new RegExp(
    String.raw`^[ \t]*(?:${namePattern})[ \t]*=[ \t]*"(?<value>(?:[^"\\\n]|\\.)*)"[ \t]*$`,
    'mu',
  ).exec(block)?.groups?.['value'];
}

/**
 * Whether a block that allows a world-open CIDR is an ingress rule, unless it only opens one
 * web port over TCP, written as plain literals.
 */
function isOpenIngress(header: string, block: string): boolean {
  const isIngress =
    /^\s*ingress\s*\{/u.test(header) ||
    /resource\s+"aws_vpc_security_group_ingress_rule"/u.test(header) ||
    (/resource\s+"aws_security_group_rule"/u.test(header) &&
      readLiteral(block, 'type') === 'ingress');
  if (!isIngress) return false;
  const protocol = readLiteral(block, '(?:ip_)?protocol')?.toLowerCase();
  const fromPort = readNumber(block, 'from_port');
  const toPort = readNumber(block, 'to_port');
  const isWebOnly =
    protocol !== undefined &&
    portProtocols.has(protocol) &&
    fromPort !== undefined &&
    fromPort === toPort &&
    publicPorts.has(fromPort);
  return !isWebOnly;
}

/**
 * The name of the attribute a line belongs to: its own assignment, or the one a multi-line
 * list it continues started on.
 */
function owningAttribute(lines: TerraformLines, lineIndex: number): string | undefined {
  for (let index = lineIndex; index >= 0; index -= 1) {
    const line = lines.structure[index] ?? '';
    const name = attributeStartPattern.exec(line)?.groups?.['name'];
    if (name !== undefined) return name;
    if (index !== lineIndex && (line.includes('{') || line.includes('}'))) return undefined;
  }
  return undefined;
}

function findHardcodedSecret(lines: TerraformLines, index: number): IacFinding | undefined {
  const line = lines.text[index] ?? '';
  const name = attributeStartPattern.exec(line)?.groups?.['name'];
  if (name === undefined || !isSecretName(name)) return undefined;
  // Only a whole literal is hardcoded: an interpolation or directive (`${`, `%{`, unless
  // escaped as `$${`/`%%{`) or a longer expression that merely starts with a string is not.
  const value = readLiteral(line, name);
  if (value === undefined || value === '' || templatePattern.test(value)) return undefined;
  if (enclosingHeaders(lines, index).some((header) => nonCredentialBlockPattern.test(header))) {
    return undefined;
  }
  const address = resourceAddress(lines, index);
  return {
    severity: 'high',
    message: `Terraform hardcodes a secret in "${name}"${address === undefined ? '' : ' of '.concat(address)}`,
    line: index + 1,
    recommendation:
      'Read the value from a sensitive variable, a secrets manager data source or the environment instead of committing it.',
  };
}

function findOpenIngress(lines: TerraformLines, index: number): IacFinding | undefined {
  if (!openCidrPattern.test(lines.text[index] ?? '')) return undefined;
  if (owningAttribute(lines, index)?.includes('cidr') !== true) return undefined;
  const blockStart = enclosingBlockStart(lines, index);
  if (blockStart === undefined) return undefined;
  if (!isOpenIngress(lines.text[blockStart] ?? '', blockText(lines, blockStart))) {
    return undefined;
  }
  const address = resourceAddress(lines, index);
  return {
    severity: 'high',
    message: `Terraform security group${address === undefined ? '' : ' '.concat(address)} allows ingress from anywhere (0.0.0.0/0)`,
    line: index + 1,
    recommendation:
      'Restrict the CIDR to known ranges (a VPN, a bastion or the load balancer) instead of the whole internet.',
  };
}

/** Findings for hardcoded secrets and world-open ingress rules in one Terraform file. */
export function analyzeTerraform(content: string): ReadonlyArray<IacFinding> {
  const text = stripTerraformComments(content).split(/\r?\n/u);
  const lines: TerraformLines = { text, structure: text.map((line) => blankStrings(line)) };
  const findings: Array<IacFinding> = [];
  for (const index of text.keys()) {
    const secret = findHardcodedSecret(lines, index);
    if (secret !== undefined) findings.push(secret);
    const ingress = findOpenIngress(lines, index);
    if (ingress !== undefined) findings.push(ingress);
  }
  return findings;
}
