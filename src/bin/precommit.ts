#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';

import { installHook, runPrecommitAudit, type PrecommitOptions } from './precommitAudit';

const program = new Command();

program
  .name('tech-audit-precommit')
  .description('Fast, local pre-commit audit over staged files only')
  .option('--install', 'Install this command as a git pre-commit hook (Husky-aware)')
  .option(
    '--fail-on <severity>',
    'Exit with code 1 when a staged-file issue is at or above this severity (critical,high,medium,low,info)',
  )
  .option('--fail-under <score>', 'Exit with code 1 when the overall score is below this value')
  .option(
    '--all-pr-aspects',
    'Run every PR-relevant aspect instead of the fast subset (slower; may need Docker/AI/network)',
  )
  .action(async (options: PrecommitOptions): Promise<void> => {
    try {
      if (options.install === true) {
        await installHook(process.cwd());
        return;
      }

      await runPrecommitAudit(options);
    } catch (error: unknown) {
      console.error(chalk.red('Pre-commit audit failed:'), error);
      process.exitCode = 1;
    }
  });

program.parse();
