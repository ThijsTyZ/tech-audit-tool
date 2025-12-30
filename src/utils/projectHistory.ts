import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface ProjectHistoryEntry {
  path: string;
  name: string;
  lastAudited: string;
}

interface ProjectHistory {
  projects: Array<ProjectHistoryEntry>;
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
      return JSON.parse(content.toString('utf-8')) as ProjectHistory;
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
    fs.writeFileSync(historyPath, JSON.stringify(history, null, 2), 'utf-8');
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

  // Remove existing entry if present
  history.projects = history.projects.filter((project) => project.path !== absolutePath);

  // Add new entry at the beginning
  history.projects.unshift({
    path: absolutePath,
    name: projectName,
    lastAudited: new Date().toISOString(),
  });

  // Keep only the most recent entries
  if (history.projects.length > maxHistoryEntries) {
    history.projects = history.projects.slice(0, maxHistoryEntries);
  }

  saveHistory(history);
}

/**
 * Get formatted list of projects for display
 */
export function getProjectChoices(): Array<{ name: string; value: string }> {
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
