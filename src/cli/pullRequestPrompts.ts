import { execSync } from 'node:child_process';

import { type DiffAwareMode } from '../types';
import { getLastBaseBranch } from '../utils/projectHistory';

interface BranchChoice {
  readonly name: string;
  readonly value: string;
}

const manualBranchValue = '__manual__';

function getRemoteBranches(projectPath: string): ReadonlyArray<BranchChoice> {
  try {
    const output = execSync('git branch -r', { cwd: projectPath, encoding: 'utf8' });
    return output
      .split('\n')
      .map((branch) => branch.trim())
      .filter((branch) => branch.length > 0 && !branch.includes('->'))
      .map((branch) => ({ name: branch.replace(/^origin\//, ''), value: branch }));
  } catch {
    return [];
  }
}

async function promptManualBranch(defaultValue: string): Promise<string> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { manualBranch } = (await inquirer.prompt([
    {
      type: 'input',
      name: 'manualBranch',
      message: 'Enter base branch name:',
      default: defaultValue,
    },
  ])) as { manualBranch: string };
  return manualBranch;
}

/** Asks for the branch the PR merges into, offering the remote branches with autocomplete. */
export async function selectBaseBranch(rootDirectory: string): Promise<string> {
  const lastBaseBranch = getLastBaseBranch(rootDirectory);
  const branches = getRemoteBranches(rootDirectory);

  if (branches.length === 0) {
    return promptManualBranch(lastBaseBranch ?? 'main');
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const autocompleteModule = await import('inquirer-autocomplete-prompt');
  inquirer.registerPrompt('autocomplete', autocompleteModule.default);

  const allChoices = [...branches, { name: '[Enter manually]', value: manualBranchValue }];
  const mainBranch = branches.find((candidate) => candidate.name === 'main');
  const defaultBranch = lastBaseBranch ?? mainBranch?.value ?? branches[0]?.value;

  const { baseBranch } = (await inquirer.prompt([
    {
      type: 'autocomplete',
      name: 'baseBranch',
      message: 'Select base branch (the branch you are merging into):',
      source: (
        _answers: Record<string, unknown>,
        input: string | undefined,
      ): Promise<ReadonlyArray<BranchChoice>> => {
        if (!input) {
          return Promise.resolve(allChoices);
        }
        const term = input.toLowerCase();
        return Promise.resolve(
          allChoices.filter((choice) => choice.name.toLowerCase().includes(term)),
        );
      },
      default: defaultBranch,
    },
  ])) as { baseBranch: string };

  if (baseBranch === manualBranchValue) {
    return promptManualBranch(lastBaseBranch ?? 'main');
  }

  return baseBranch;
}

/** Asks how strictly the review limits itself to the PR's changes. */
export async function selectDiffAwareScope(
  defaultValue: DiffAwareMode = 'suppress',
): Promise<DiffAwareMode> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { scope } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'scope',
      message: 'Select PR review scope:',
      choices: [
        {
          name: 'PR changes only (Recommended — hide pre-existing issues outside diff)',
          value: 'suppress',
        },
        {
          name: 'All issues in modified files (Include pre-existing issues with demoted severity)',
          value: 'demote',
        },
        {
          name: 'Full project audit (No diff filtering)',
          value: 'off',
        },
      ],
      default: defaultValue,
    },
  ])) as { scope: DiffAwareMode };
  return scope;
}
