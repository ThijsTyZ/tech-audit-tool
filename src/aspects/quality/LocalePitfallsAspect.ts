import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';
import { extractAddedLines } from '../../utils/unifiedDiff';

// €/£/¥ are unambiguous currency symbols. A bare dollar sign also appears in regex
// sources ("prefix + '$'") and template interpolation ('${'), so dollar-based checks
// additionally require a money-related identifier on the line.
const unambiguousLeadingConcatenationPattern = /['"]\s*[€£¥]\s*['"]\s*\+/;
const unambiguousTrailingConcatenationPattern = /\+\s*['"][^'"]{0,3}[€£¥][^'"]{0,3}['"]/;
const unambiguousTemplatePattern = /`[^`]*[€£¥]\$\{|\$\{[^}]*\}\s*[€£¥]/;
const dollarLeadingConcatenationPattern = /['"]\s*\$\s*['"]\s*\+/;
const dollarTrailingConcatenationPattern = /\+\s*['"][^'"]{0,3}\$[^'"]{0,3}['"]/;
const dollarTemplatePattern = /`[^`]*\$\$\{/;

// Identifiers that suggest a value represents money. Matched as whole identifier
// segments ('price', 'totalPrice', 'fee_total', 'shipping_fee') so that e.g.
// 'feedback' does not match via 'fee'. A lookbehind is used instead of \b because
// \b treats '_' as a word character and would miss trailing snake_case segments.
const moneyWords: ReadonlyArray<string> = [
  'price',
  'amount',
  'total',
  'cost',
  'money',
  'balance',
  'fee',
  'salary',
  'revenue',
  'discount',
  'currency',
];
const capitalizedMoneyWords = moneyWords.map(
  (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`,
);
const moneyIdentifierPattern = new RegExp(
  `(?<![A-Za-z])(?:${moneyWords.join('|')})(?![a-z])|(?:${capitalizedMoneyWords.join('|')})(?![a-z])`,
);

const toFixedPattern = /\.toFixed\s*\(/;

// Currency symbols excluding the '${' of template interpolation.
const currencySymbolPattern = /[€£¥]|\$(?!\{)/;

// Two or more distinct date-part getters combined with a quoted separator or a
// template literal indicate manual date *string* assembly. A bare '+' is not enough:
// numeric expressions like getHours() * 60 + getMinutes() are not formatting.
const datePartGetterPattern = /\.get(?:Date|Day|Month|FullYear|Hours|Minutes)\s*\(\)/g;
const stringAssemblySignalPattern = /[`'"]/;

// Hardcoded date-format tokens passed to a format() call (moment/dayjs style or
// date-fns style). Requires two tokens joined by a separator, so ordinary words
// containing 'MM' or 'DD' (SUMMARY, COMMENT) do not match.
const dateFormatToken = '(?:DD|dd|MM|YYYY|yyyy)';
const dateFormatSequence = `${dateFormatToken}[-/. :]${dateFormatToken}`;
const dateFormatMethodPattern = new RegExp(
  `\\.format\\s*\\(\\s*['"\`][^'"\`]*${dateFormatSequence}`,
);
const dateFormatFunctionPattern = new RegExp(
  `\\bformat\\s*\\(\\s*[^,)]+,\\s*['"\`][^'"\`]*${dateFormatSequence}`,
);

// The classic regex-based thousands separator hack: value.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const thousandsSeparatorHack = String.raw`\B(?=(\d{3})`;

const intlUsagePattern = /\bIntl\s*\./;
const toLocalePattern = /\.toLocale(?:Date|Time)?String\s*\(/;

function checkCurrencyConcatenation(
  trimmed: string,
  lineNumber: number,
  filePath: string,
): AuditIssue | undefined {
  const hasUnambiguousCurrency =
    unambiguousLeadingConcatenationPattern.test(trimmed) ||
    unambiguousTrailingConcatenationPattern.test(trimmed) ||
    unambiguousTemplatePattern.test(trimmed);
  const hasDollarCurrency =
    moneyIdentifierPattern.test(trimmed) &&
    (dollarLeadingConcatenationPattern.test(trimmed) ||
      dollarTrailingConcatenationPattern.test(trimmed) ||
      dollarTemplatePattern.test(trimmed));
  if (hasUnambiguousCurrency || hasDollarCurrency) {
    return {
      severity: 'medium',
      message: 'Currency symbol concatenated to a value instead of using Intl.NumberFormat',
      filePath,
      line: lineNumber,
      snippet: trimmed.slice(0, 120),
      recommendation:
        "Use Intl.NumberFormat with { style: 'currency', currency: '...' } so the symbol, its position and the separators follow the user locale.",
    };
  }
  return undefined;
}

function checkToFixedForMoney(
  trimmed: string,
  lineNumber: number,
  filePath: string,
): AuditIssue | undefined {
  if (!toFixedPattern.test(trimmed)) {
    return undefined;
  }
  const isMoneyContext =
    moneyIdentifierPattern.test(trimmed) || currencySymbolPattern.test(trimmed);
  if (isMoneyContext) {
    return {
      severity: 'medium',
      message: 'toFixed() used to format a monetary value',
      filePath,
      line: lineNumber,
      snippet: trimmed.slice(0, 120),
      recommendation:
        "toFixed() ignores locale decimal separators and grouping. Use Intl.NumberFormat with { style: 'currency' } (or minimumFractionDigits) instead.",
    };
  }
  return undefined;
}

function checkManualDateAssembly(
  trimmed: string,
  lineNumber: number,
  filePath: string,
): AuditIssue | undefined {
  const getterMatches = trimmed.match(datePartGetterPattern);
  if (getterMatches === null) {
    return undefined;
  }
  const distinctGetters = new Set(getterMatches);
  if (distinctGetters.size >= 2 && stringAssemblySignalPattern.test(trimmed)) {
    return {
      severity: 'medium',
      message: 'Date assembled manually from date-part getters',
      filePath,
      line: lineNumber,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Use Intl.DateTimeFormat (or toLocaleDateString) instead of concatenating getDate()/getMonth()/getFullYear(), so the order and separators follow the user locale.',
    };
  }
  return undefined;
}

function checkHardcodedDateFormat(
  trimmed: string,
  lineNumber: number,
  filePath: string,
): AuditIssue | undefined {
  if (dateFormatMethodPattern.test(trimmed) || dateFormatFunctionPattern.test(trimmed)) {
    return {
      severity: 'low',
      message: 'Hardcoded date format string',
      filePath,
      line: lineNumber,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'A fixed pattern like DD/MM/YYYY shows the same order for every user. Prefer Intl.DateTimeFormat, or the locale-aware format tokens of your date library (e.g. "L"/"LL").',
    };
  }
  return undefined;
}

function checkThousandsSeparatorHack(
  trimmed: string,
  lineNumber: number,
  filePath: string,
): AuditIssue | undefined {
  if (trimmed.includes(thousandsSeparatorHack)) {
    return {
      severity: 'medium',
      message: 'Regex-based thousands separator instead of Intl.NumberFormat',
      filePath,
      line: lineNumber,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Use Intl.NumberFormat (or Number.prototype.toLocaleString) so grouping and separators follow the user locale instead of hardcoding commas.',
    };
  }
  return undefined;
}

function analyzeLine(
  lineContent: string,
  lineNumber: number,
  filePath: string,
): ReadonlyArray<AuditIssue> {
  const trimmed = lineContent.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return [];
  }

  const issues: Array<AuditIssue> = [];

  // Currency concatenation is a pitfall even next to locale-aware calls:
  // `'$' + total.toLocaleString()` still hardcodes the symbol and its position.
  const currencyIssue = checkCurrencyConcatenation(trimmed, lineNumber, filePath);
  if (currencyIssue) {
    issues.push(currencyIssue);
  }

  // The remaining checks treat a line that already uses Intl or toLocale*() as
  // locale-aware.
  const isLocaleAwareLine = intlUsagePattern.test(trimmed) || toLocalePattern.test(trimmed);
  if (!isLocaleAwareLine) {
    const checks = [
      checkToFixedForMoney(trimmed, lineNumber, filePath),
      checkManualDateAssembly(trimmed, lineNumber, filePath),
      checkHardcodedDateFormat(trimmed, lineNumber, filePath),
      checkThousandsSeparatorHack(trimmed, lineNumber, filePath),
    ];
    for (const issue of checks) {
      if (issue) {
        issues.push(issue);
      }
    }
  }

  return issues;
}

function analyzeSource(content: string, filePath: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  for (const [index, line] of content.split('\n').entries()) {
    issues.push(...analyzeLine(line, index + 1, filePath));
  }
  return issues;
}

function analyzeDiff(diffText: string, filePath: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  for (const addedLine of extractAddedLines(diffText)) {
    issues.push(...analyzeLine(addedLine.content, addedLine.lineNumber, filePath));
  }
  return issues;
}

export class LocalePitfallsAspect implements AuditAspect {
  public readonly id = 'locale-pitfalls' as AspectId;
  public readonly name = 'Locale Pitfalls';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        if (context.isPullRequestMode) {
          allIssues.push(...analyzeDiff(await context.getDiff(file), file));
        } else {
          allIssues.push(...analyzeSource(await context.readFile(file), file));
        }
      } catch {
        // Ignore read errors
      }
    }

    const score = calculateDensityScore(allIssues, sourceFiles.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} locale pitfall(s) in hardcoded date/number/currency formatting.`
          : 'No locale pitfalls detected in date/number/currency formatting.',
      details: `Scanned ${sourceFiles.length.toString()} files for hardcoded formatting that should use Intl (currency concatenation, toFixed for money, manual date assembly, hardcoded date formats, regex thousands separators).`,
      issues: allIssues,
    };
  }
}
