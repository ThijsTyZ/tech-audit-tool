import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { buildLineIndex, getLineNumber } from '../../utils/lineIndex';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

const i18nDependencyNames = new Set([
  'i18next',
  'react-i18next',
  'next-i18next',
  'next-intl',
  'vue-i18n',
  '@angular/localize',
  '@ngx-translate/core',
  'react-intl',
  '@formatjs/intl',
  'lingui',
  '@lingui/core',
]);

const localeDirectoryNames = new Set([
  'locales',
  'locale',
  'i18n',
  'lang',
  'langs',
  'translations',
]);
const localeCodePattern = /^[a-z]{2}(?:-[a-z]{2})?$/i;

const templateExtensions = ['.tsx', '.jsx', '.vue', '.html'];
const codeAndTemplateExtensions = ['.ts', '.tsx', '.js', '.jsx', '.vue', '.html'];

// Tags whose inner text is never user-facing copy, or (for `Trans`) is an
// intentional i18n-library default/fallback rather than hardcoded text.
const excludedTextTagNames = new Set(['script', 'style', 'code', 'pre', 'Trans', 'Translation']);

const translationKeyPatterns: ReadonlyArray<RegExp> = [
  // Bare `t('key')` — the common `const { t } = useTranslation()` destructure.
  /(?:^|[^.\w$])t\(\s*['"]([^'"]+)['"]/g,
  // Vue's injected `$t('key')`.
  /\$t\(\s*['"]([^'"]+)['"]/g,
  // Any `obj.t('key')` chain (`this.t(`, `i18n.t(`, `props.t(`, ...).
  /\.t\(\s*['"]([^'"]+)['"]/g,
  // `translate('key')`.
  /\btranslate\(\s*['"]([^'"]+)['"]/g,
  // Angular `@ngx-translate` pipe: `'key' | translate`.
  /['"]([^'"]+)['"]\s*\|\s*translate\b/g,
  // react-i18next's Trans component: an i18nKey attribute value.
  /i18nKey\s*=\s*["']([^"']+)["']/g,
];

interface PackageJsonDependencies {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

async function hasI18nDependency(context: AuditContext): Promise<boolean> {
  if (!(await context.fileExists('package.json'))) return false;

  try {
    const content = await context.readFile('package.json');
    const packageJson = JSON.parse(content) as PackageJsonDependencies;
    const allDependencyNames = new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
    ]);
    return [...allDependencyNames].some((name) => i18nDependencyNames.has(name));
  } catch {
    return false;
  }
}

function isLikelyLocaleFile(relativePath: string): boolean {
  if (!relativePath.toLowerCase().endsWith('.json')) return false;

  const segments = relativePath.toLowerCase().split('/');
  if (segments.some((segment) => localeDirectoryNames.has(segment))) return true;

  const filenameWithoutExtension = (segments.at(-1) ?? '').replace(/\.json$/, '');
  return localeCodePattern.test(filenameWithoutExtension);
}

function extractLocaleLanguage(relativePath: string): string | undefined {
  const segments = relativePath.split('/');
  for (const segment of segments.slice(0, -1)) {
    if (localeCodePattern.test(segment)) return segment.toLowerCase();
  }

  const filenameWithoutExtension = (segments.at(-1) ?? '').replace(/\.json$/i, '');
  return localeCodePattern.test(filenameWithoutExtension)
    ? filenameWithoutExtension.toLowerCase()
    : undefined;
}

function flattenLocaleKeys(value: unknown, prefix: string): Array<string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }

  const keys: Array<string> = [];
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    keys.push(...flattenLocaleKeys(nested, prefix ? `${prefix}.${key}` : key));
  }
  return keys;
}

interface LocaleData {
  readonly unionKeys: ReadonlySet<string>;
  readonly keysByLanguage: ReadonlyMap<string, ReadonlySet<string>>;
  readonly localeFileByKey: ReadonlyMap<string, string>;
  readonly fileCount: number;
}

async function loadLocaleData(context: AuditContext): Promise<LocaleData> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const localeFiles = context.files.filter((file) => {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    return !gitignoreFilter.ignores(relativePath) && isLikelyLocaleFile(relativePath);
  });

  const unionKeys = new Set<string>();
  const keysByLanguage = new Map<string, Set<string>>();
  const localeFileByKey = new Map<string, string>();

  for (const file of localeFiles) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    try {
      const content = await context.readFile(file);
      const parsed: unknown = JSON.parse(content);
      const keys = flattenLocaleKeys(parsed, '');

      const language = extractLocaleLanguage(relativePath);
      const languageKeys = language
        ? (keysByLanguage.get(language) ?? new Set<string>())
        : undefined;

      for (const key of keys) {
        unionKeys.add(key);
        if (!localeFileByKey.has(key)) localeFileByKey.set(key, relativePath);
        languageKeys?.add(key);
      }
      if (language && languageKeys) keysByLanguage.set(language, languageKeys);
    } catch {
      // Ignore unreadable or invalid-JSON locale files
    }
  }

  return { unionKeys, keysByLanguage, localeFileByKey, fileCount: localeFiles.length };
}

function stripNonTextBlocks(content: string): string {
  return content
    .replaceAll(/<script[\s\S]*?<\/script>/gi, '')
    .replaceAll(/<style[\s\S]*?<\/style>/gi, '');
}

function looksLikeTranslatableText(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 2 && /[a-zA-Z]/.test(trimmed) && !trimmed.startsWith('http');
}

const tagTextPattern = /<([a-zA-Z][\w.-]*)\b[^>]*>([^<>{}\n]{2,}?)<\/\1>/g;
const hardcodedAttributePattern =
  /(?<![:[])\b(placeholder|title|alt|aria-label)\s*=\s*["']([^"']{2,})["']/g;

function detectHardcodedText(content: string, relativePath: string): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const stripped = stripNonTextBlocks(content);
  const lineIndex = buildLineIndex(stripped);

  for (const match of stripped.matchAll(tagTextPattern)) {
    const tagName = match[1] ?? '';
    const text = match[2] ?? '';
    if (excludedTextTagNames.has(tagName) || !looksLikeTranslatableText(text)) continue;

    issues.push({
      severity: 'low',
      confidence: 'low',
      message: `Hardcoded text "${text.trim().slice(0, 60)}" inside <${tagName}> is not routed through i18n`,
      filePath: relativePath,
      line: getLineNumber(lineIndex, match.index),
      recommendation:
        'Route user-facing copy through the translation function instead of a literal.',
    });
  }

  for (const match of stripped.matchAll(hardcodedAttributePattern)) {
    const attributeName = match[1] ?? '';
    const text = match[2] ?? '';
    if (!looksLikeTranslatableText(text)) continue;

    issues.push({
      severity: 'low',
      confidence: 'low',
      message: `Hardcoded "${attributeName}" attribute text "${text.trim().slice(0, 60)}" is not routed through i18n`,
      filePath: relativePath,
      line: getLineNumber(lineIndex, match.index),
      recommendation: `Pass a translated string to "${attributeName}" instead of a literal.`,
    });
  }

  return issues;
}

function filterIssuesToChangedLines(
  issues: ReadonlyArray<AuditIssue>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): ReadonlyArray<AuditIssue> {
  if (changedRanges === undefined) return [];
  return issues.filter((issue) => {
    const line = issue.line;
    if (line === undefined) return false;
    return changedRanges.some((range) => line >= range.start && line <= range.end);
  });
}

function pickBaselineLanguage(
  keysByLanguage: ReadonlyMap<string, ReadonlySet<string>>,
): string | undefined {
  let baseline: string | undefined;
  let baselineSize = -1;
  for (const [language, keys] of keysByLanguage) {
    const isLarger = keys.size > baselineSize;
    const isTiePreferringEnglish = keys.size === baselineSize && language === 'en';
    if (isLarger || isTiePreferringEnglish) {
      baseline = language;
      baselineSize = keys.size;
    }
  }
  return baseline;
}

function buildConsistencyIssues(localeData: LocaleData): Array<AuditIssue> {
  const { keysByLanguage } = localeData;
  if (keysByLanguage.size < 2) return [];

  const baseline = pickBaselineLanguage(keysByLanguage);
  if (baseline === undefined) return [];
  const baselineKeys = keysByLanguage.get(baseline) ?? new Set<string>();

  const issues: Array<AuditIssue> = [];
  for (const [language, keys] of keysByLanguage) {
    if (language === baseline) continue;
    const missingKeys = [...baselineKeys].filter((key) => !keys.has(key));
    if (missingKeys.length === 0) continue;

    issues.push({
      severity: 'medium',
      confidence: 'medium',
      message: `Locale "${language}" is missing ${missingKeys.length.toString()} translation key(s) present in "${baseline}" (e.g. ${missingKeys
        .slice(0, 5)
        .map((key) => `"${key}"`)
        .join(', ')})`,
      recommendation: `Add the missing key(s) to the "${language}" locale file(s) so it stays in sync with "${baseline}".`,
    });
  }
  return issues;
}

export class I18nReadinessAspect implements AuditAspect {
  public readonly id = 'i18n-readiness' as AspectId;
  public readonly name = 'i18n Readiness';

  public async run(context: AuditContext): Promise<AspectResult> {
    const localeData = await loadLocaleData(context);
    const hasEvidenceOfI18n = localeData.fileCount > 0 || (await hasI18nDependency(context));

    if (!hasEvidenceOfI18n) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No i18n setup detected — skipping i18n readiness checks.',
        details: 'No i18n library dependency or locale files were found in the project.',
        issues: [],
      };
    }

    const gitignoreFilter = await createGitignoreFilter(context);
    const templateFiles = await filterSourceFiles(context, gitignoreFilter, templateExtensions);
    const codeFiles = await filterSourceFiles(context, gitignoreFilter, codeAndTemplateExtensions);

    const changedRangesByFile = context.isPullRequestMode
      ? await this.getChangedRangesByFile(context)
      : undefined;

    const hardcodedTextIssues: Array<AuditIssue> = [];
    for (const file of templateFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const fileIssues = detectHardcodedText(content, relativePath);

        if (changedRangesByFile === undefined) {
          hardcodedTextIssues.push(...fileIssues);
        } else {
          const changedRanges = changedRangesByFile.get(
            path.resolve(context.projectRoot, relativePath),
          );
          hardcodedTextIssues.push(...filterIssuesToChangedLines(fileIssues, changedRanges));
        }
      } catch {
        // Ignore read errors
      }
    }

    const usedKeys = new Map<string, { readonly filePath: string; readonly line: number }>();
    for (const file of codeFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const lineIndex = buildLineIndex(content);

        for (const pattern of translationKeyPatterns) {
          for (const match of content.matchAll(pattern)) {
            const key = match[1];
            if (key !== undefined && !usedKeys.has(key)) {
              usedKeys.set(key, {
                filePath: relativePath,
                line: getLineNumber(lineIndex, match.index),
              });
            }
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    const missingKeyIssues: Array<AuditIssue> =
      localeData.fileCount === 0
        ? []
        : [...usedKeys]
            .filter(([key]) => !localeData.unionKeys.has(key))
            .map(([key, location]) => ({
              severity: 'high' as const,
              confidence: 'medium' as const,
              message: `Translation key "${key}" is used in code but missing from locale files`,
              filePath: location.filePath,
              line: location.line,
              recommendation: `Add "${key}" to the locale file(s), or fix the key if this is a typo.`,
            }));

    const unusedKeyIssues: Array<AuditIssue> = context.isPullRequestMode
      ? []
      : [...localeData.unionKeys]
          .filter((key) => !usedKeys.has(key))
          .map((key) => ({
            severity: 'low' as const,
            confidence: 'low' as const,
            message: `Translation key "${key}" exists in locale files but is not referenced in code`,
            filePath: localeData.localeFileByKey.get(key) ?? '',
            recommendation: `Remove "${key}" if it's unused, or verify it isn't referenced via a dynamic key.`,
          }));

    const consistencyIssues = buildConsistencyIssues(localeData);

    const allIssues = [
      ...hardcodedTextIssues,
      ...missingKeyIssues,
      ...unusedKeyIssues,
      ...consistencyIssues,
    ];
    const score = calculateDensityScore(allIssues, templateFiles.length + codeFiles.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} i18n readiness issue(s).`
          : 'No i18n readiness issues found.',
      details: `Scanned ${templateFiles.length.toString()} template file(s) for hardcoded text, ${codeFiles.length.toString()} file(s) for translation key usage, and ${localeData.fileCount.toString()} locale file(s) for missing/unused/inconsistent keys.`,
      issues: allIssues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async getChangedRangesByFile(
    context: AuditContext,
  ): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
    try {
      const diff = await context.getDiff();
      const gitRoot = context.monorepoRoot ?? context.projectRoot;
      const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
      for (const [filePath, ranges] of extractChangedLineRangesByFile(diff)) {
        rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
      }
      return rangesByAbsolutePath;
    } catch {
      return new Map();
    }
  }
}
