import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseAzureRepoFromRemote } from './azureDevopsApi';
import { parseBitbucketRepoContextFromRemote } from './bitbucketApi';
import { detectRepoFromGitRemote } from './githubApi';
import { parseGitlabRepoContextFromRemote } from './gitlabApi';

export interface ProjectHistoryEntry {
  path: string;
  name: string;
  lastAudited: string;
  lastBaseBranch?: string;
  lastSelectedAspects?: ReadonlyArray<string>;
}

interface ProjectHistory {
  projects: ReadonlyArray<ProjectHistoryEntry>;
}

const maxHistoryEntries = 20;

/**
 * Get the path to the project history file
 */
export function getHistoryPath(): string {
  return path.join(os.homedir(), '.tech-audit-history.json');
}

/**
 * Load project history from file
 */
export function loadHistory(): ProjectHistory {
  const historyPath = getHistoryPath();

  try {
    if (fs.existsSync(historyPath)) {
      const content = fs.readFileSync(historyPath);
      return JSON.parse(content.toString('utf8')) as ProjectHistory;
    }
  } catch (error) {
    console.warn(`Warning: Could not load project history: ${(error as Error).message}`);
  }

  return { projects: [] };
}

/**
 * Save project history to file
 */
export function saveHistory(history: ProjectHistory): void {
  const historyPath = getHistoryPath();

  try {
    fs.writeFileSync(historyPath, JSON.stringify(history, null, 2), 'utf8');
  } catch (error) {
    console.warn(`Warning: Could not save project history: ${(error as Error).message}`);
  }
}

/**
 * Add or update a project in the history
 */
export function addProjectToHistory(projectPath: string, projectName: string): void {
  const history = loadHistory();
  const absolutePath = path.resolve(projectPath);
  const existing = history.projects.find((project) => project.path === absolutePath);

  const newEntry: ProjectHistoryEntry = {
    ...existing,
    path: absolutePath,
    name: projectName,
    lastAudited: new Date().toISOString(),
  };

  const updatedProjects = [
    newEntry,
    ...history.projects.filter((project) => project.path !== absolutePath),
  ].slice(0, maxHistoryEntries);

  saveHistory({ projects: updatedProjects });
}

/**
 * Get formatted list of projects for display
 */
export function getProjectChoices(): ReadonlyArray<{ name: string; value: string }> {
  const history = loadHistory();

  return history.projects.map((project) => {
    const lastAudited = new Date(project.lastAudited);
    const now = new Date();
    const diffMs = now.getTime() - lastAudited.getTime();
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffDays = Math.floor(diffHours / 24);

    let timeAgo: string;
    if (diffHours < 1) {
      timeAgo = 'just now';
    } else if (diffHours < 24) {
      timeAgo = `${diffHours.toString()} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
    } else if (diffDays === 1) {
      timeAgo = 'yesterday';
    } else {
      timeAgo = `${diffDays.toString()} days ago`;
    }

    return {
      name: `${project.path} (${project.name}, last audited: ${timeAgo})`,
      value: project.path,
    };
  });
}

/**
 * Get the last used base branch for a project
 */
export function getLastBaseBranch(projectPath: string): string | undefined {
  const history = loadHistory();
  const absolutePath = path.resolve(projectPath);
  const entry = history.projects.find((project) => project.path === absolutePath);
  return entry?.lastBaseBranch;
}

/**
 * Get a project history entry by path
 */
export function getProjectHistoryEntry(projectPath: string): ProjectHistoryEntry | undefined {
  const history = loadHistory();
  const absolutePath = path.resolve(projectPath);
  return history.projects.find((project) => project.path === absolutePath);
}

/**
 * Save the selected aspects for a project
 */
export function saveSelectedAspects(projectPath: string, aspects: ReadonlyArray<string>): void {
  const history = loadHistory();
  const absolutePath = path.resolve(projectPath);
  const isKnownProject = history.projects.some((project) => project.path === absolutePath);

  if (isKnownProject) {
    const updated = history.projects.map((project) =>
      project.path === absolutePath ? { ...project, lastSelectedAspects: [...aspects] } : project,
    );
    saveHistory({ projects: updated });
  } else {
    const newEntry: ProjectHistoryEntry = {
      path: absolutePath,
      name: path.basename(absolutePath),
      lastAudited: new Date().toISOString(),
      lastSelectedAspects: [...aspects],
    };
    saveHistory({ projects: [newEntry, ...history.projects].slice(0, maxHistoryEntries) });
  }
}

/**
 * Save the last used base branch for a project
 */
export function saveLastBaseBranch(projectPath: string, branch: string): void {
  const history = loadHistory();
  const absolutePath = path.resolve(projectPath);
  const isKnownProject = history.projects.some((project) => project.path === absolutePath);

  if (isKnownProject) {
    const updated = history.projects.map((project) =>
      project.path === absolutePath ? { ...project, lastBaseBranch: branch } : project,
    );
    saveHistory({ projects: updated });
  } else {
    const newEntry: ProjectHistoryEntry = {
      path: absolutePath,
      name: path.basename(absolutePath),
      lastAudited: new Date().toISOString(),
      lastBaseBranch: branch,
    };
    saveHistory({ projects: [newEntry, ...history.projects].slice(0, maxHistoryEntries) });
  }
}

/**
 * Find a local project checkout that matches the given GitHub owner/repo.
 * Checks cwd first, then searches project history.
 */
export function findLocalProjectByRepo(owner: string, repo: string): string | undefined {
  const targetOwner = owner.toLowerCase();
  const targetRepo = repo.toLowerCase();

  const isMatch = (directory: string): boolean => {
    try {
      const detected = detectRepoFromGitRemote(directory);
      return (
        detected.owner.toLowerCase() === targetOwner && detected.repo.toLowerCase() === targetRepo
      );
    } catch {
      return false;
    }
  };

  // Check cwd first
  const cwd = process.cwd();
  if (isMatch(cwd)) {
    return cwd;
  }

  // Check project history
  const history = loadHistory();
  for (const project of history.projects) {
    if (fs.existsSync(project.path) && isMatch(project.path)) {
      return project.path;
    }
  }

  return undefined;
}

/**
 * Find a local project checkout that matches the given Azure DevOps repo name.
 * Matches on the `_git/<repo>` component of the git remote URL.
 * Checks cwd first, then searches project history.
 */
export function findLocalProjectByAzureRepo(repo: string): string | undefined {
  const targetRepo = repo.toLowerCase();

  const isMatch = (directory: string): boolean => {
    let remoteUrl: string;
    try {
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      remoteUrl = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
        cwd: directory,
        encoding: 'utf8',
      }).trim();
    } catch {
      return false;
    }
    const detectedRepo = parseAzureRepoFromRemote(remoteUrl);
    return detectedRepo?.toLowerCase() === targetRepo;
  };

  // Check cwd first
  const cwd = process.cwd();
  if (isMatch(cwd)) {
    return cwd;
  }

  // Check project history
  const history = loadHistory();
  for (const project of history.projects) {
    if (fs.existsSync(project.path) && isMatch(project.path)) {
      return project.path;
    }
  }

  return undefined;
}

/**
 * Find a local project checkout that matches the given GitLab host and project path
 * (`<namespace>/<project>`, which may include nested subgroups). Matching on project
 * path alone would conflate identically-named projects on different GitLab instances
 * (e.g. gitlab.com vs. a self-managed host), so both must match.
 * Checks cwd first, then searches project history.
 */
export function findLocalProjectByGitlabRepo(
  host: string,
  projectPath: string,
): string | undefined {
  const targetHost = host.toLowerCase();
  const targetProjectPath = projectPath.toLowerCase();

  const isMatch = (directory: string): boolean => {
    let remoteUrl: string;
    try {
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      remoteUrl = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
        cwd: directory,
        encoding: 'utf8',
      }).trim();
    } catch {
      return false;
    }
    const detected = parseGitlabRepoContextFromRemote(remoteUrl);
    return (
      detected?.host.toLowerCase() === targetHost &&
      detected.projectPath.toLowerCase() === targetProjectPath
    );
  };

  // Check cwd first
  const cwd = process.cwd();
  if (isMatch(cwd)) {
    return cwd;
  }

  // Check project history
  const history = loadHistory();
  for (const project of history.projects) {
    if (fs.existsSync(project.path) && isMatch(project.path)) {
      return project.path;
    }
  }

  return undefined;
}

/**
 * Find a local project checkout that matches the given Bitbucket workspace and repo
 * slug. Matching on repo slug alone would conflate identically-named repos in
 * different workspaces, so both must match.
 * Checks cwd first, then searches project history.
 */
export function findLocalProjectByBitbucketRepo(
  workspace: string,
  repoSlug: string,
): string | undefined {
  const targetWorkspace = workspace.toLowerCase();
  const targetRepoSlug = repoSlug.toLowerCase();

  const isMatch = (directory: string): boolean => {
    let remoteUrl: string;
    try {
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      remoteUrl = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
        cwd: directory,
        encoding: 'utf8',
      }).trim();
    } catch {
      return false;
    }
    const detected = parseBitbucketRepoContextFromRemote(remoteUrl);
    return (
      detected?.workspace.toLowerCase() === targetWorkspace &&
      detected.repoSlug.toLowerCase() === targetRepoSlug
    );
  };

  // Check cwd first
  const cwd = process.cwd();
  if (isMatch(cwd)) {
    return cwd;
  }

  // Check project history
  const history = loadHistory();
  for (const project of history.projects) {
    if (fs.existsSync(project.path) && isMatch(project.path)) {
      return project.path;
    }
  }

  return undefined;
}
