import chalk from 'chalk';

import { isNonInteractiveMode } from '../cli/options';
import { type AspectMetadata } from '../config/aspects';
import { type ProjectProfile } from '../core/ProjectProfileDetector';
import { type AspectId, type AuditCategory, type AuditConfig, type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';

const categoryOrder: ReadonlyArray<AuditCategory> = [
  'typescript',
  'eslint',
  'quality',
  'security',
  'privacy',
  'architecture',
  'process',
  'devops',
  'vibecheck',
];

const categoryLabels: Readonly<Record<AuditCategory, string>> = {
  typescript: 'TypeScript',
  eslint: 'ESLint',
  quality: 'Quality',
  security: 'Security',
  privacy: 'Privacy',
  architecture: 'Architecture',
  process: 'Process',
  devops: 'DevOps',
  vibecheck: 'Vibe Check',
};

function parseAspectIdList(value: string): ReadonlySet<string> {
  return new Set(value.split(',').map((s) => s.trim().toLowerCase()));
}

/**
 * Ids listed in the `DISABLED_ASPECTS` env var (comma-separated), e.g. the
 * Docker-based aspects on a CI runner without Docker.
 */
function readDisabledAspectIds(): ReadonlySet<string> {
  const disabledAspectsEnvironment = process.env['DISABLED_ASPECTS'];
  return disabledAspectsEnvironment ? parseAspectIdList(disabledAspectsEnvironment) : new Set();
}

export async function selectAspectIds(
  allAspects: ReadonlyArray<AspectMetadata>,
  projectProfile?: ProjectProfile,
  previouslySelectedAspects?: ReadonlyArray<string>,
  isAllAspectsFlagSet = false,
): Promise<ReadonlyArray<AspectId>> {
  const disabledAspectIds = readDisabledAspectIds();
  const availableAspects = allAspects.filter((aspect) => !disabledAspectIds.has(aspect.id));
  const enabledAspectsEnvironment = process.env['ENABLED_ASPECTS'];
  if (enabledAspectsEnvironment) {
    const environmentAspects = parseAspectIdList(enabledAspectsEnvironment);
    // Validate the allowlist against every aspect, so one that only names
    // disabled aspects is respected instead of falling back to all of them.
    const allowed = allAspects.filter((a) => environmentAspects.has(a.id));
    if (allowed.length > 0) {
      const selected = allowed.filter((a) => !disabledAspectIds.has(a.id)).map((a) => a.id);
      if (selected.length === 0) {
        throw new Error(
          'Every aspect in ENABLED_ASPECTS is also listed in DISABLED_ASPECTS; nothing to audit.',
        );
      }
      return selected;
    }

    console.warn(
      chalk.yellow(
        'Warning: No valid aspects found in ENABLED_ASPECTS. Falling back to interactive selection.',
      ),
    );
  }

  if (isAllAspectsFlagSet || isNonInteractiveMode()) {
    return availableAspects.map((aspect) => aspect.id);
  }

  const previousSet = previouslySelectedAspects ? new Set(previouslySelectedAspects) : undefined;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { Separator } = inquirer;

  const aspectsByCategory = new Map<AuditCategory, typeof availableAspects>();
  for (const aspect of availableAspects) {
    const group = aspectsByCategory.get(aspect.category) ?? [];
    aspectsByCategory.set(aspect.category, [...group, aspect]);
  }

  const choices: Array<
    { name: string; value: string; checked: boolean } | InstanceType<typeof Separator>
  > = [];

  for (const category of categoryOrder) {
    const group = aspectsByCategory.get(category);
    if (!group || group.length === 0) continue;

    choices.push(new Separator(`── ${categoryLabels[category]} ${'─'.repeat(50)}`));
    for (const aspect of group) {
      let isChecked: boolean;
      if (previousSet) {
        isChecked = previousSet.has(aspect.id);
      } else if (aspect.relevance && projectProfile) {
        isChecked = aspect.relevance(projectProfile);
      } else {
        isChecked = true;
      }

      const isNotDetected =
        !previousSet && projectProfile && aspect.relevance && !aspect.relevance(projectProfile);
      const suffix = isNotDetected ? chalk.dim(' (not detected)') : '';

      choices.push({
        name: `${aspect.name.padEnd(35)}${chalk.dim(aspect.description)}${suffix}`,
        value: aspect.value,
        checked: isChecked,
      });
    }
  }

  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'aspects',
      message: 'Select aspects to audit:',
      choices,
      pageSize: choices.length,
      validate: (answer: ReadonlyArray<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one aspect.';
        return true;
      },
    },
  ])) as { readonly aspects: ReadonlyArray<string> };
  return answers.aspects as ReadonlyArray<AspectId>;
}

export async function selectLevelFilter(): Promise<ReadonlyArray<Severity>> {
  const levelFilterEnvironment = process.env['LEVEL_FILTER'];
  if (levelFilterEnvironment) {
    const environmentLevels = levelFilterEnvironment
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is Severity => allSeverityLevels.includes(s as Severity));
    if (environmentLevels.length > 0) return environmentLevels;

    console.warn(
      chalk.yellow(
        'Warning: No valid levels found in LEVEL_FILTER. Falling back to interactive selection.',
      ),
    );
  }

  if (isNonInteractiveMode()) {
    return allSeverityLevels;
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'levels',
      message: 'Select issue levels to include in the report:',
      choices: allSeverityLevels.map((level) => ({ name: level, value: level, checked: true })),
      validate: (answer: ReadonlyArray<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one level.';
        return true;
      },
    },
  ])) as { readonly levels: ReadonlyArray<string> };
  return answers.levels as ReadonlyArray<Severity>;
}

/**
 * Interactively asks whether to produce an issues-only report. Only relevant for
 * the `markdown` and `html` formats; other formats are already issue-focused or
 * machine-readable. Returns `false` in non-interactive mode.
 */
export async function selectIssuesOnly(format: string | undefined): Promise<boolean> {
  if (format !== 'markdown' && format !== 'html') {
    return false;
  }
  if (isNonInteractiveMode()) {
    return false;
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldShowIssuesOnly } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldShowIssuesOnly',
      message: 'Show only issues (omit scores, summaries and passing info)?',
      default: false,
    },
  ])) as { shouldShowIssuesOnly: boolean };
  return shouldShowIssuesOnly;
}

export function filterAspectsByConfig(
  selectedAspectIds: ReadonlyArray<AspectId>,
  config: AuditConfig,
): ReadonlyArray<AspectId> {
  if (config.aspects === undefined) {
    return selectedAspectIds;
  }

  let filtered = [...selectedAspectIds];

  if (config.aspects.enabled !== undefined && config.aspects.enabled.length > 0) {
    const enabledSet = new Set(config.aspects.enabled);
    filtered = filtered.filter((id) => enabledSet.has(id));
  }

  if (config.aspects.disabled !== undefined && config.aspects.disabled.length > 0) {
    const disabledSet = new Set(config.aspects.disabled);
    filtered = filtered.filter((id) => !disabledSet.has(id));
  }

  return filtered;
}

/**
 * Drops the aspects that need the project's own tooling, printing which ones, when the review runs
 * on a clone without `--install-deps`; returns `aspects` unchanged otherwise.
 */
export function excludeLocalToolingAspects(
  aspects: ReadonlyArray<AspectMetadata>,
  isRemoteReview: boolean,
  isInstallingDependencies: boolean,
): ReadonlyArray<AspectMetadata> {
  if (!isRemoteReview || isInstallingDependencies) return aspects;
  const toolingAspects = aspects.filter((aspect) => aspect.isLocalToolingRequired);
  if (toolingAspects.length === 0) return aspects;

  console.log(
    chalk.yellow(
      `\nNote: ${String(toolingAspects.length)} aspect(s) require local tooling and are excluded ` +
        'in remote mode without --install-deps:',
    ),
  );
  for (const aspect of toolingAspects) {
    console.log(chalk.yellow(`  - ${aspect.name}`));
  }
  return aspects.filter((aspect) => !aspect.isLocalToolingRequired);
}
