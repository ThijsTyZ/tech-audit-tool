import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

// Currency symbol glued to a value via string concatenation, e.g. '"$" + amount' or 'amount + " €"'.
const leadingCurrencyConcatenationPattern = /['"]\s*[€£¥$]\s*['"]\s*\+/;
const trailingCurrencyConcatenationPattern = /\+\s*['"][^'"]{0,3}[€£¥$][^'"]{0,3}['"]/;

// Currency symbol glued to a value inside a template literal, e.g. `€${price}` or `${price} £`.
const currencyTemplatePattern = /`[^`]*[€£¥$]\$\{|\$\{[^}]*\}\s*[€£¥]/;

// Identifiers that suggest a value represents money.
const moneyIdentifierPattern =
  /\b(?:price|amount|total|cost|money|balance|fee|salary|revenue|discount|currency)\w*/i;

const toFixedPattern = /\.toFixed\s*\(/;

// Two or more date-part getters combined on one line indicate manual date assembly.
const datePartGetterPattern = /\.get(?:Date|Day|Month|FullYear|Hours|Minutes)\s*\(\)/g;

// Hardcoded date-format tokens passed to a format() call (moment/dayjs style or date-fns style).
const dateFormatMethodPattern = /\.format\s*\(\s*['"`][^'"`]*(?:DD|MM|YYYY)[^'"`]*['"`]/;
const dateFormatFunctionPattern =
  /\bformat\s*\(\s*[^,)]+,\s*['"`][^'"`]*(?:dd|DD|MM|yyyy|YYYY)[^'"`]*['"`]/;

// The classic regex-based thousands separator hack: value.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const thousandsSeparatorHack = String.raw`\B(?=(\d{3})`;

const intlUsagePattern = /\bIntl\s*\./;
const toLocalePattern = /\.toLocale(?:Date|Time)?String\s*\(/;

function checkCurrencyConcatenation(
  trimmed: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  const hasCurrencyConcatenation =
    leadingCurrencyConcatenationPattern.test(trimmed) ||
    trailingCurrencyConcatenationPattern.test(trimmed) ||
    currencyTemplatePattern.test(trimmed);
  if (hasCurrencyConcatenation) {
    return {
      severity: 'medium',
      message: 'Currency symbol concatenated to a value instead of using Intl.NumberFormat',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        "Use Intl.NumberFormat with { style: 'currency', currency: '...' } so the symbol, its position and the separators follow the user locale.",
    };
  }
  return undefined;
}

function checkToFixedForMoney(
  trimmed: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  const isMoneyContext = moneyIdentifierPattern.test(trimmed) || /[€£¥$]/.test(trimmed);
  if (toFixedPattern.test(trimmed) && isMoneyContext) {
    return {
      severity: 'medium',
      message: 'toFixed() used to format a monetary value',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        "toFixed() ignores locale decimal separators and grouping. Use Intl.NumberFormat with { style: 'currency' } (or minimumFractionDigits) instead.",
    };
  }
  return undefined;
}

function checkManualDateAssembly(
  trimmed: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  const getterMatches = trimmed.match(datePartGetterPattern);
  if (getterMatches !== null && getterMatches.length >= 2) {
    return {
      severity: 'medium',
      message: 'Date assembled manually from date-part getters',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Use Intl.DateTimeFormat (or toLocaleDateString) instead of concatenating getDate()/getMonth()/getFullYear(), so the order and separators follow the user locale.',
    };
  }
  return undefined;
}

function checkHardcodedDateFormat(
  trimmed: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  if (dateFormatMethodPattern.test(trimmed) || dateFormatFunctionPattern.test(trimmed)) {
    return {
      severity: 'low',
      message: 'Hardcoded date format string',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'A fixed pattern like DD/MM/YYYY shows the same order for every user. Prefer Intl.DateTimeFormat, or the locale-aware format tokens of your date library (e.g. "L"/"LL").',
    };
  }
  return undefined;
}

function checkThousandsSeparatorHack(
  line: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  if (line.includes(thousandsSeparatorHack)) {
    return {
      severity: 'medium',
      message: 'Regex-based thousands separator instead of Intl.NumberFormat',
      filePath,
      line: index + 1,
      snippet: line.trim().slice(0, 120),
      recommendation:
        'Use Intl.NumberFormat (or Number.prototype.toLocaleString) so grouping and separators follow the user locale instead of hardcoding commas.',
    };
  }
  return undefined;
}

function analyzeFile(content: string, filePath: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }
    // Lines that already use Intl or toLocale*() are considered locale-aware.
    if (intlUsagePattern.test(trimmed) || toLocalePattern.test(trimmed)) {
      continue;
    }

    const checks = [
      checkCurrencyConcatenation(trimmed, index, filePath),
      checkToFixedForMoney(trimmed, index, filePath),
      checkManualDateAssembly(trimmed, index, filePath),
      checkHardcodedDateFormat(trimmed, index, filePath),
      checkThousandsSeparatorHack(line, index, filePath),
    ];
    for (const issue of checks) {
      if (issue) {
        issues.push(issue);
      }
    }
  }

  return issues;
}

export class LocalePitfallsAspect implements AuditAspect {
  public readonly id = 'locale-pitfalls' as AspectId;
  public readonly name = 'Locale Pitfalls';

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        allIssues.push(...analyzeFile(content, file));
      } catch {
        // Ignore read errors
      }
    }

    // Density-based scoring: deductions relative to file count
    const fileCount = Math.max(1, sourceFiles.length);
    const rawDeduction = allIssues.reduce((sum, issue) => {
      if (issue.severity === 'medium') return sum + 5;
      return sum + 2;
    }, 0);
    const densityFactor = Math.min(rawDeduction, rawDeduction / (fileCount / 10));
    const score = Math.max(0, Math.round(100 - densityFactor));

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
