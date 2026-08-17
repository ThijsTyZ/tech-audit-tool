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

const featureFlagDependencyNames = new Set([
  'launchdarkly-js-client-sdk',
  'launchdarkly-react-client-sdk',
  'launchdarkly-node-server-sdk',
  '@launchdarkly/node-server-sdk',
  '@launchdarkly/js-client-sdk',
  'unleash-client',
  'unleash-proxy-client',
  '@unleash/proxy-client-react',
  'flagsmith',
  'flagsmith-nodejs',
  '@flagsmith/react',
  'configcat-js',
  'configcat-node',
  '@growthbook/growthbook',
  '@growthbook/growthbook-react',
  '@splitsoftware/splitio',
  '@splitsoftware/splitio-react',
  '@openfeature/server-sdk',
  '@openfeature/web-sdk',
  '@openfeature/react-sdk',
]);

// Matches common local flag-registry file names: flags.json, .flagsrc.json,
// feature-flags.json, feature_flags.json, featureFlags.config.json, etc.
const flagConfigFileNamePattern = /^\.?(?:feature[-_]?flags?|flags)(?:rc)?(?:\.config)?\.json$/i;

// Presence of any of these keys on a flag entry counts as cleanup metadata.
const cleanupMetadataKeys = new Set([
  'expires',
  'expiresAt',
  'expiryDate',
  'expiry',
  'removeBy',
  'removeAfter',
  'cleanupDate',
  'cleanupBy',
  'sunset',
  'sunsetDate',
  'ttl',
  'reviewBy',
  'reviewDate',
  'ticket',
]);

// Presence of any of these keys signals the flag still has gradual/targeted
// rollout logic, so a boolean enabled/default/value isn't necessarily stale.
const rolloutIndicatorKeys = new Set([
  'percentage',
  'rollout',
  'rolloutPercentage',
  'conditions',
  'rules',
  'environments',
  'variants',
  'segments',
  'targeting',
]);

const featureFlagUsagePatterns: ReadonlyArray<RegExp> = [
  // Unambiguous, feature-flag-specific names — safe to match as a receiver's
  // method too (e.g. `flags.isFeatureEnabled('x')`).
  /\b(?:isFeatureEnabled|isFlagEnabled|useFlag|useFeatureFlag|featureEnabled)\(\s*['"]([\w.-]+)['"]/g,
  // Generic verbs that are common on unrelated receivers (permissions, form
  // fields, ...) — only match a standalone/imported call, not `obj.isEnabled(...)`.
  /(?<![.\w])(?:isEnabled|hasFeature|getFlag|checkFlag)\(\s*['"]([\w.-]+)['"]/g,
  /\b(?:ldClient|launchDarklyClient)\.variation\(\s*['"]([\w.-]+)['"]/g,
  /\bunleash\.isEnabled\(\s*['"]([\w.-]+)['"]/g,
  /\bflagsmith\.(?:hasFeature|getValue)\(\s*['"]([\w.-]+)['"]/g,
  /\b(?:flags|featureFlags|FEATURE_FLAGS)\.([A-Za-z_]\w*)\b/g,
];

interface PackageJsonDependencies {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

async function hasFeatureFlagDependency(context: AuditContext): Promise<boolean> {
  if (!(await context.fileExists('package.json'))) return false;

  try {
    const content = await context.readFile('package.json');
    const packageJson = JSON.parse(content) as PackageJsonDependencies;
    const allDependencyNames = new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
    ]);
    return [...allDependencyNames].some((name) => featureFlagDependencyNames.has(name));
  } catch {
    return false;
  }
}

function isLikelyFlagConfigFile(relativePath: string): boolean {
  return flagConfigFileNamePattern.test(path.basename(relativePath));
}

// Supports both `{ "flagName": ... }` and `{ "flags": { "flagName": ... } }` shapes.
function extractFlagMap(parsed: unknown): Record<string, unknown> | undefined {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;

  const record = parsed as Record<string, unknown>;
  const nested = record['flags'];
  if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return record;
}

const regExpSpecialCharacterPattern = /[.*+?^${}()|[\]\\]/g;

function escapeForRegExp(value: string): string {
  return value.replaceAll(regExpSpecialCharacterPattern, String.raw`\$&`);
}

function findKeyLine(content: string, key: string, lineIndex: ReadonlyArray<number>): number {
  const pattern = new RegExp(String.raw`"${escapeForRegExp(key)}"\s*:`);
  const match = pattern.exec(content);
  return match ? getLineNumber(lineIndex, match.index) : 1;
}

interface FlagEntry {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
  readonly rawValue: unknown;
}

interface FlagConfigData {
  readonly entries: ReadonlyArray<FlagEntry>;
  readonly flagNames: ReadonlySet<string>;
  // Number of files whose name matched the flag-config pattern, regardless of
  // whether they were readable/parseable — used for "is a config present?"
  // evidence and for the scan-summary text.
  readonly fileCount: number;
  // Number of those files that were actually read, parsed as JSON, and had a
  // flag map extracted from them — used to gate the code/config cross-reference
  // checks, so a broken config file isn't silently treated as an empty one.
  readonly parsedFileCount: number;
}

async function loadFlagConfigData(context: AuditContext): Promise<FlagConfigData> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const configFiles = context.files.filter((file) => {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    return !gitignoreFilter.ignores(relativePath) && isLikelyFlagConfigFile(relativePath);
  });

  const entries: Array<FlagEntry> = [];
  const flagNames = new Set<string>();
  let parsedFileCount = 0;

  for (const file of configFiles) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    try {
      const content = await context.readFile(file);
      const parsed: unknown = JSON.parse(content);
      const flagMap = extractFlagMap(parsed);
      if (!flagMap) continue;
      parsedFileCount += 1;

      const lineIndex = buildLineIndex(content);
      for (const [name, rawValue] of Object.entries(flagMap)) {
        if (name.startsWith('$')) continue;

        flagNames.add(name);
        entries.push({
          name,
          filePath: relativePath,
          line: findKeyLine(content, name, lineIndex),
          rawValue,
        });
      }
    } catch {
      // Ignore unreadable or invalid-JSON config files
    }
  }

  return { entries, flagNames, fileCount: configFiles.length, parsedFileCount };
}

function hasCleanupMetadata(entry: Readonly<Record<string, unknown>>): boolean {
  return Object.keys(entry).some((key) => cleanupMetadataKeys.has(key));
}

interface AlwaysState {
  readonly stateKey: string;
  readonly value: boolean;
}

function findAlwaysOnOrOffState(entry: Readonly<Record<string, unknown>>): AlwaysState | undefined {
  for (const stateKey of ['enabled', 'default', 'value']) {
    const value = entry[stateKey];
    if (typeof value !== 'boolean') continue;

    const hasRolloutIndicator = Object.keys(entry).some((key) => rolloutIndicatorKeys.has(key));
    if (!hasRolloutIndicator) return { stateKey, value };
  }
  return undefined;
}

function analyzeFlagConfigEntries(entries: ReadonlyArray<FlagEntry>): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  for (const { name, filePath, line, rawValue } of entries) {
    if (typeof rawValue === 'boolean') {
      issues.push({
        severity: 'medium',
        confidence: 'medium',
        message: `Flag "${name}" is hardcoded to always-${rawValue ? 'on' : 'off'} — likely a stale flag that can be removed.`,
        filePath,
        line,
        recommendation: `Remove the "${name}" flag and inline the ${rawValue.toString()} behavior once it's confirmed stable.`,
      });
      continue;
    }

    if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) continue;
    const entryRecord = rawValue as Record<string, unknown>;

    const alwaysState = findAlwaysOnOrOffState(entryRecord);
    if (alwaysState) {
      issues.push({
        severity: 'medium',
        confidence: 'low',
        message: `Flag "${name}" is always-${alwaysState.value ? 'on' : 'off'} with no rollout targeting — likely a stale flag that can be removed.`,
        filePath,
        line,
        recommendation: `Remove the "${name}" flag and inline the ${alwaysState.value.toString()} behavior once it's confirmed stable.`,
      });
    }

    if (!hasCleanupMetadata(entryRecord)) {
      issues.push({
        severity: 'low',
        confidence: 'low',
        message: `Flag "${name}" has no cleanup/expiry metadata.`,
        filePath,
        line,
        recommendation:
          'Add an expiry/cleanup date (e.g. "expires" or "removeBy") so this flag gets revisited instead of accumulating as debt.',
      });
    }
  }

  return issues;
}

interface FlagUsageLocation {
  readonly filePath: string;
  readonly line: number;
}

// The first-seen location is always defined (an entry is only ever created
// alongside it); `all` additionally keeps every later occurrence so PR mode
// can prefer one that actually falls inside the changed lines.
interface FlagUsageEntry {
  readonly first: FlagUsageLocation;
  readonly all: ReadonlyArray<FlagUsageLocation>;
}

async function collectFlagUsage(
  context: AuditContext,
  sourceFiles: ReadonlyArray<string>,
): Promise<Map<string, FlagUsageEntry>> {
  const usedFlags = new Map<string, { first: FlagUsageLocation; all: Array<FlagUsageLocation> }>();

  for (const file of sourceFiles) {
    try {
      const content = await context.readFile(file);
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      const lineIndex = buildLineIndex(content);

      for (const pattern of featureFlagUsagePatterns) {
        for (const match of content.matchAll(pattern)) {
          const name = match[1];
          if (name === undefined) continue;

          const location = {
            filePath: relativePath,
            line: getLineNumber(lineIndex, match.index),
          };
          const existingEntry = usedFlags.get(name);
          if (existingEntry) {
            existingEntry.all.push(location);
          } else {
            usedFlags.set(name, { first: location, all: [location] });
          }
        }
      }
    } catch {
      // Ignore read errors
    }
  }

  return usedFlags;
}

// PR mode scans each changed file's full content but only reports issues
// anchored to changed lines, so prefer an occurrence within the changed
// ranges over the (possibly unchanged, pre-existing) first occurrence.
function pickUsageLocation(
  entry: FlagUsageEntry,
  changedRangesByFile: ReadonlyMap<string, ReadonlyArray<LineRange>> | undefined,
  projectRoot: string,
): FlagUsageLocation {
  if (!changedRangesByFile) return entry.first;

  const withinChangedRange = entry.all.find((location) => {
    const ranges = changedRangesByFile.get(path.resolve(projectRoot, location.filePath));
    return (
      ranges?.some((range) => location.line >= range.start && location.line <= range.end) ?? false
    );
  });
  return withinChangedRange ?? entry.first;
}

function filterIssuesByDiff(
  issues: ReadonlyArray<AuditIssue>,
  changedRangesByFile: ReadonlyMap<string, ReadonlyArray<LineRange>>,
  projectRoot: string,
): ReadonlyArray<AuditIssue> {
  return issues.filter((issue) => {
    const { line, filePath } = issue;
    if (line === undefined || filePath === undefined) return false;

    const ranges = changedRangesByFile.get(path.resolve(projectRoot, filePath));
    if (!ranges) return false;
    return ranges.some((range) => line >= range.start && line <= range.end);
  });
}

export class FeatureFlagHygieneAspect implements AuditAspect {
  public readonly id = 'feature-flag-hygiene' as AspectId;
  public readonly name = 'Feature-Flag Hygiene';

  public async run(context: AuditContext): Promise<AspectResult> {
    const flagConfigData = await loadFlagConfigData(context);
    const hasSdkDependency = await hasFeatureFlagDependency(context);

    if (flagConfigData.fileCount === 0 && !hasSdkDependency) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary:
          'No feature-flag configuration or SDK detected — skipping feature-flag hygiene checks.',
        details: 'No flag config file or feature-flag SDK dependency was found in the project.',
        issues: [],
      };
    }

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);
    const usedFlags = await collectFlagUsage(context, sourceFiles);
    const changedRangesByFile = context.isPullRequestMode
      ? await this.getChangedRangesByFile(context)
      : undefined;

    const configEntryIssues = analyzeFlagConfigEntries(flagConfigData.entries);

    const missingFromConfigIssues: Array<AuditIssue> =
      flagConfigData.parsedFileCount === 0
        ? []
        : [...usedFlags]
            .filter(([name]) => !flagConfigData.flagNames.has(name))
            .map(([name, entry]) => {
              const location = pickUsageLocation(entry, changedRangesByFile, context.projectRoot);
              return {
                severity: 'medium' as const,
                confidence: 'low' as const,
                message: `Flag "${name}" is referenced in code but not defined in the flag config.`,
                filePath: location.filePath,
                line: location.line,
                recommendation: `Add "${name}" to the flag config, or fix the name if this is a typo/stale reference.`,
              };
            });

    const deadFlagIssues: Array<AuditIssue> =
      context.isPullRequestMode || flagConfigData.parsedFileCount === 0
        ? []
        : flagConfigData.entries
            .filter((entry) => !usedFlags.has(entry.name))
            .map((entry) => ({
              severity: 'low' as const,
              confidence: 'low' as const,
              message: `Flag "${entry.name}" is defined in the flag config but not referenced anywhere in code — likely dead.`,
              filePath: entry.filePath,
              line: entry.line,
              recommendation: `Remove "${entry.name}" from the flag config if it's unused, or verify it isn't referenced dynamically.`,
            }));

    const diffFilterableIssues = [...configEntryIssues, ...missingFromConfigIssues];
    const scopedIssues = changedRangesByFile
      ? filterIssuesByDiff(diffFilterableIssues, changedRangesByFile, context.projectRoot)
      : diffFilterableIssues;

    const allIssues = [...scopedIssues, ...deadFlagIssues];
    const score = calculateDensityScore(allIssues, sourceFiles.length + flagConfigData.fileCount);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} feature-flag hygiene issue(s).`
          : 'No feature-flag hygiene issues found.',
      details: `Scanned ${sourceFiles.length.toString()} source file(s) for flag usage and ${flagConfigData.fileCount.toString()} flag config file(s) for stale/always-on-off flags and missing cleanup metadata.`,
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
