import chalk from 'chalk';
import path from 'node:path';

import { getReportsDirectory, type CliOptions, type ProjectInfo } from '../cli/options';
import { firstNonBlank } from '../services/aiProviderCredentials';
import { type AuditResult } from '../types';

function getProjectSuffixedOutputPath(
  outputPath: string,
  project: ProjectInfo,
  totalProjects: number,
): string {
  if (totalProjects <= 1) {
    return outputPath;
  }
  const extension = path.extname(outputPath);
  const base = path.basename(outputPath, extension);
  const directory = path.dirname(outputPath);
  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  return path.join(directory, `${base}-${safeProjectName}${extension}`);
}

/**
 * Writes the score badge: shields.io endpoint JSON (`--badge-output`) and/or a
 * self-contained SVG (`--badge-svg-output`). In a multi-project (monorepo) run,
 * each path is suffixed with the project name (matching `getOutputFilename`'s
 * convention) so each project gets its own badge instead of the last project
 * audited silently overwriting the others.
 */
export async function writeBadgeFile(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
): Promise<void> {
  if (options.badgeOutput === undefined && options.badgeSvgOutput === undefined) return;

  const fs = await import('node:fs/promises');
  const { badgeReporter } = await import('../reporters/BadgeReporter');

  const badges = [
    {
      outputPath: options.badgeOutput,
      kind: 'JSON',
      render: (): string => badgeReporter.generateBadge(result),
    },
    {
      outputPath: options.badgeSvgOutput,
      kind: 'SVG',
      render: (): string => badgeReporter.generateSvgBadge(result),
    },
  ];

  for (const { outputPath, kind, render } of badges) {
    if (outputPath === undefined) continue;
    const badgeOutputPath = getProjectSuffixedOutputPath(outputPath, project, totalProjects);
    try {
      await fs.writeFile(badgeOutputPath, render());
      console.log(chalk.green(`Badge ${kind} written to: ${badgeOutputPath}`));
    } catch (error) {
      console.error(chalk.red(`Failed to write badge ${kind} to ${badgeOutputPath}:`), error);
    }
  }
}

/**
 * Opt-in (`--benchmark`): submits anonymous scores to the configured benchmark
 * server and attaches the returned peer percentiles to the result. Skipped in
 * PR mode, where scores describe a diff rather than the whole codebase. Never
 * fails the audit — a benchmark error only produces a warning.
 */
export async function applyPeerBenchmark(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
): Promise<AuditResult> {
  if (options.benchmark !== true) return result;
  if (result.isPullRequestMode) {
    console.log(chalk.gray('Peer benchmark skipped: PR mode scores only cover the diff.'));
    return result;
  }
  const serverUrl = firstNonBlank(options.benchmarkUrl, process.env['BENCHMARK_URL']);
  if (serverUrl === undefined) {
    console.warn(chalk.yellow('Peer benchmark skipped: set --benchmark-url or BENCHMARK_URL.'));
    return result;
  }

  const { runPeerBenchmark } = await import('../utils/benchmarkClient');
  const token = firstNonBlank(process.env['BENCHMARK_TOKEN']);
  try {
    const benchmark = await runPeerBenchmark(result, project.path, {
      serverUrl,
      salt: process.env['BENCHMARK_SALT'] ?? '',
      ...(token === undefined ? {} : { token }),
    });
    if (benchmark === undefined) {
      console.log(
        chalk.gray('Peer benchmark: not enough peer projects yet to report percentiles.'),
      );
      return result;
    }
    console.log(
      chalk.cyan(
        `📊 Peer benchmark: ${
          benchmark.overallPercentile === undefined
            ? 'per-aspect percentiles only'
            : `${benchmark.overallPercentile.toString()}th percentile overall`
        } (cohort ${benchmark.cohort}, ${benchmark.cohortSize.toString()} projects)`,
      ),
    );
    return { ...result, benchmark };
  } catch (error) {
    console.warn(chalk.yellow('Warning: Peer benchmark failed:'), error);
    return result;
  }
}

/**
 * Writes a shareable SVG scorecard (overall score, letter grade, improvement
 * streak, and unlocked achievements) when `--scorecard-output` is set, and logs
 * the awarded streak and achievements to the console. The streak is derived from
 * the score history recorded by earlier (non-PR) audits in the same reports
 * directory; in PR mode it reflects that main-branch history when present.
 */
export async function writeScorecardFile(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
): Promise<void> {
  if (options.scorecardOutput === undefined) return;

  const fs = await import('node:fs/promises');
  const { loadHistory } = await import('../core/ScoreHistory');
  const { summarizeAchievements } = await import('../core/Achievements');
  const { scorecardReporter } = await import('../reporters/ScorecardReporter');

  const history = await loadHistory(getReportsDirectory(project));
  const entries = history.entries;
  // `writeScorecardFile` runs before this audit is appended to the history, but
  // guard against ordering changes: drop a trailing entry that is this same run.
  const previousEntries =
    entries.length > 0 && entries.at(-1)?.timestamp === result.timestamp
      ? entries.slice(0, -1)
      : entries;
  const summary = summarizeAchievements(result, previousEntries);

  const scorecardPath = getProjectSuffixedOutputPath(
    options.scorecardOutput,
    project,
    totalProjects,
  );

  try {
    await fs.writeFile(scorecardPath, scorecardReporter.generateScorecard(result, summary));
    console.log(chalk.green(`Scorecard SVG written to: ${scorecardPath}`));
  } catch (error) {
    console.error(chalk.red(`Failed to write scorecard SVG to ${scorecardPath}:`), error);
    return;
  }

  if (summary.improvementStreak > 0) {
    console.log(
      chalk.cyan(
        `🔥 Improvement streak: ${summary.improvementStreak.toString()} consecutive ${
          summary.improvementStreak === 1 ? 'audit' : 'audits'
        }`,
      ),
    );
  }
  if (summary.achievements.length > 0) {
    console.log(
      chalk.cyan(
        `Achievements: ${summary.achievements
          .map((achievement) => `${achievement.icon} ${achievement.label}`)
          .join(', ')}`,
      ),
    );
  }
}

/**
 * Posts the audit summary to Slack and/or Microsoft Teams incoming webhooks, when
 * configured via `--slack-webhook`/`SLACK_WEBHOOK_URL` or
 * `--teams-webhook`/`TEAMS_WEBHOOK_URL`. Runs regardless of `--report` format so it
 * fires alongside file-based reports and PR-posting modes alike. Failures are logged
 * but never abort the audit.
 */
export async function sendWebhookNotifications(
  result: AuditResult,
  options: CliOptions,
): Promise<void> {
  // Falsy check (not `!== undefined`): the GitHub Action always sets
  // SLACK_WEBHOOK_URL/TEAMS_WEBHOOK_URL from their inputs, which GitHub Actions
  // resolves to an empty string (not unset) when the caller left the input blank.
  const slackWebhookUrl = options.slackWebhook || process.env['SLACK_WEBHOOK_URL'] || undefined;
  const teamsWebhookUrl = options.teamsWebhook || process.env['TEAMS_WEBHOOK_URL'] || undefined;
  if (slackWebhookUrl === undefined && teamsWebhookUrl === undefined) return;

  const reportUrl = options.pullRequestUrl;

  if (slackWebhookUrl !== undefined) {
    try {
      const { slackNotifier } = await import('../reporters/SlackNotifier');
      await slackNotifier.sendNotification(slackWebhookUrl, result, reportUrl);
      console.log(chalk.green('Slack notification sent.'));
    } catch (error) {
      console.error(chalk.red('Failed to send Slack notification:'), error);
    }
  }

  if (teamsWebhookUrl !== undefined) {
    try {
      const { teamsNotifier } = await import('../reporters/TeamsNotifier');
      await teamsNotifier.sendNotification(teamsWebhookUrl, result, reportUrl);
      console.log(chalk.green('Teams notification sent.'));
    } catch (error) {
      console.error(chalk.red('Failed to send Teams notification:'), error);
    }
  }
}
