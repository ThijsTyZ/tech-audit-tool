import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

import {
  loadHistory,
  saveHistory,
  addProjectToHistory,
  findLocalProjectByBitbucketRepo,
  findLocalProjectByGitlabRepo,
  findLocalProjectByRepo,
  getProjectChoices,
  getHistoryPath,
  getLastBaseBranch,
  saveLastBaseBranch,
  getProjectHistoryEntry,
  saveSelectedAspects,
} from './projectHistory';

const mocks = vi.hoisted(() => ({
  fs: {
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
    writeFileSync: vi.fn(),
  },
  os: {
    homedir: vi.fn(),
  },
  path: {
    join: vi.fn(),
    resolve: vi.fn(),
    basename: vi.fn(),
  },
  detectRepoFromGitRemote: vi.fn(),
  execFileSync: vi.fn(),
}));

vi.mock('node:fs', () => ({
  default: mocks.fs,
  ...mocks.fs,
}));

vi.mock('node:os', () => ({
  default: mocks.os,
  ...mocks.os,
}));

vi.mock('node:path', async () => {
  return {
    default: {
      ...mocks.path,
    },
    ...mocks.path,
  };
});

vi.mock('node:child_process', () => ({
  execFileSync: mocks.execFileSync,
}));

vi.mock('./githubApi', () => ({
  detectRepoFromGitRemote: mocks.detectRepoFromGitRemote,
}));

describe('projectHistory', () => {
  const mockHomedir = '/home/user';
  const mockHistoryPath = '/home/user/.tech-audit-history.json';

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.os.homedir.mockReturnValue(mockHomedir);
    mocks.path.join.mockReturnValue(mockHistoryPath);
    mocks.path.resolve.mockImplementation((p: string) =>
      p.startsWith('/') ? p : `/resolved/${p}`,
    );
    mocks.path.basename.mockImplementation((p: string) => p.split('/').pop() ?? p);
  });

  describe('getHistoryPath', () => {
    it('should return path in user home directory', () => {
      const hPath = getHistoryPath();
      expect(hPath).toBe(mockHistoryPath);
      expect(mocks.os.homedir).toHaveBeenCalled();
      expect(mocks.path.join).toHaveBeenCalledWith(mockHomedir, '.tech-audit-history.json');
    });
  });

  describe('loadHistory', () => {
    it('should return empty keys if file does not exist', () => {
      mocks.fs.existsSync.mockReturnValue(false);
      expect(loadHistory()).toEqual({ projects: [] });
    });

    it('should return parsed history if file exists', () => {
      const mockHistory = { projects: [{ path: '/p1', name: 'p1', lastAudited: 'date' }] };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(mockHistory));

      expect(loadHistory()).toEqual(mockHistory);
    });

    it('should return empty if parsing fails', () => {
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue('invalid json');

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(loadHistory()).toEqual({ projects: [] });
      expect(consoleSpy).toHaveBeenCalled();
    });
  });

  describe('saveHistory', () => {
    it('should write history to file', () => {
      const history = { projects: [] };
      saveHistory(history);
      expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(
        mockHistoryPath,
        JSON.stringify(history, null, 2),
        'utf8',
      );
    });

    it('should warn if write fails', () => {
      mocks.fs.writeFileSync.mockImplementation(() => {
        throw new Error('Write failed');
      });
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      saveHistory({ projects: [] });
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Could not save project history'),
      );
    });
  });

  describe('addProjectToHistory', () => {
    it('should add new project to start of history', () => {
      // Empty initial history
      mocks.fs.existsSync.mockReturnValue(false);

      const now = new Date('2023-01-01T12:00:00Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);

      addProjectToHistory('/new/project', 'New Project');

      expect(mocks.fs.writeFileSync).toHaveBeenCalledWith(
        mockHistoryPath,
        expect.stringContaining('"path": "/new/project"'),
        'utf8',
      );

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string; name: string; lastAudited: string }>;
      };
      expect(writtenHistory.projects).toHaveLength(1);
      const first = writtenHistory.projects[0];
      if (!first) throw new Error('Missing project');
      expect(first).toEqual({
        path: '/new/project', // mocked resolve logic returns identity for absolute path
        name: 'New Project',
        lastAudited: now.toISOString(),
      });

      vi.useRealTimers();
    });

    it('should move existing project to top', () => {
      const existingHistory = {
        projects: [
          { path: '/other/project', name: 'Other', lastAudited: 'old-date' },
          { path: '/target/project', name: 'Target', lastAudited: 'old-date' },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(existingHistory));

      addProjectToHistory('/target/project', 'Target');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string }>;
      };

      expect(writtenHistory.projects).toHaveLength(2);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({ path: '/target/project' }),
      );
      expect(writtenHistory.projects[1]).toEqual(
        expect.objectContaining({ path: '/other/project' }),
      );
    });

    it('should preserve existing fields like lastBaseBranch when updating an entry', () => {
      const existingHistory = {
        projects: [
          {
            path: '/target/project',
            name: 'Target',
            lastAudited: 'old-date',
            lastBaseBranch: 'main',
          },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(existingHistory));

      addProjectToHistory('/target/project', 'Target');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string; lastBaseBranch?: string }>;
      };

      expect(writtenHistory.projects).toHaveLength(1);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({ path: '/target/project', lastBaseBranch: 'main' }),
      );
    });

    it('should limit history size', () => {
      const manyProjects = Array.from({ length: 25 }, (_, index) => ({
        path: `/p${index}`,
        name: `p${index}`,
        lastAudited: 'date',
      }));

      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify({ projects: manyProjects }));

      addProjectToHistory('/new/one', 'New One');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ name: string }>;
      };

      expect(writtenHistory.projects).toHaveLength(20);
      expect(writtenHistory.projects[0]).toEqual(expect.objectContaining({ name: 'New One' }));
    });
  });

  describe('getLastBaseBranch', () => {
    it('should return undefined when history is empty', () => {
      mocks.fs.existsSync.mockReturnValue(false);
      expect(getLastBaseBranch('/some/project')).toBeUndefined();
    });

    it('should return undefined when project is not in history', () => {
      const history = {
        projects: [{ path: '/other/project', name: 'Other', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      expect(getLastBaseBranch('/some/project')).toBeUndefined();
    });

    it('should return lastBaseBranch when project has one', () => {
      const history = {
        projects: [
          { path: '/some/project', name: 'Some', lastAudited: 'date', lastBaseBranch: 'develop' },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      expect(getLastBaseBranch('/some/project')).toBe('develop');
    });
  });

  describe('saveLastBaseBranch', () => {
    it('should update lastBaseBranch for an existing project', () => {
      const history = {
        projects: [{ path: '/some/project', name: 'Some', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      saveLastBaseBranch('/some/project', 'feature');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string; lastBaseBranch?: string }>;
      };

      expect(writtenHistory.projects).toHaveLength(1);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({ path: '/some/project', lastBaseBranch: 'feature' }),
      );
    });

    it('should overwrite a previously stored lastBaseBranch', () => {
      const history = {
        projects: [
          {
            path: '/some/project',
            name: 'Some',
            lastAudited: 'date',
            lastBaseBranch: 'old-branch',
          },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      saveLastBaseBranch('/some/project', 'new-branch');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string; lastBaseBranch?: string }>;
      };

      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({ path: '/some/project', lastBaseBranch: 'new-branch' }),
      );
    });

    it('should create a new entry when project is not in history', () => {
      mocks.fs.existsSync.mockReturnValue(false);

      saveLastBaseBranch('/new/project', 'main');

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{ path: string; lastBaseBranch?: string }>;
      };

      expect(writtenHistory.projects).toHaveLength(1);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({ path: '/new/project', name: 'project', lastBaseBranch: 'main' }),
      );
    });
  });

  describe('getProjectHistoryEntry', () => {
    it('should return undefined when history is empty', () => {
      mocks.fs.existsSync.mockReturnValue(false);
      expect(getProjectHistoryEntry('/some/project')).toBeUndefined();
    });

    it('should return undefined when project is not in history', () => {
      const history = {
        projects: [{ path: '/other/project', name: 'Other', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      expect(getProjectHistoryEntry('/some/project')).toBeUndefined();
    });

    it('should return the entry when project exists in history', () => {
      const history = {
        projects: [
          {
            path: '/some/project',
            name: 'Some',
            lastAudited: 'date',
            lastBaseBranch: 'main',
            lastSelectedAspects: ['eslint', 'typescript'],
          },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      const entry = getProjectHistoryEntry('/some/project');
      expect(entry).toBeDefined();
      expect(entry?.name).toBe('Some');
      expect(entry?.lastBaseBranch).toBe('main');
      expect(entry?.lastSelectedAspects).toEqual(['eslint', 'typescript']);
    });
  });

  describe('saveSelectedAspects', () => {
    it('should update lastSelectedAspects for an existing project', () => {
      const history = {
        projects: [{ path: '/some/project', name: 'Some', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      saveSelectedAspects('/some/project', ['eslint', 'prettier', 'typescript']);

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{
          path: string;
          lastSelectedAspects?: ReadonlyArray<string>;
        }>;
      };

      expect(writtenHistory.projects).toHaveLength(1);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({
          path: '/some/project',
          lastSelectedAspects: ['eslint', 'prettier', 'typescript'],
        }),
      );
    });

    it('should preserve other fields when updating selected aspects', () => {
      const history = {
        projects: [
          {
            path: '/some/project',
            name: 'Some',
            lastAudited: 'date',
            lastBaseBranch: 'develop',
          },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      saveSelectedAspects('/some/project', ['eslint']);

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{
          path: string;
          lastBaseBranch?: string;
          lastSelectedAspects?: ReadonlyArray<string>;
        }>;
      };

      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({
          path: '/some/project',
          lastBaseBranch: 'develop',
          lastSelectedAspects: ['eslint'],
        }),
      );
    });

    it('should create a new entry when project is not in history', () => {
      mocks.fs.existsSync.mockReturnValue(false);

      saveSelectedAspects('/new/project', ['eslint', 'prettier']);

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{
          path: string;
          name: string;
          lastSelectedAspects?: ReadonlyArray<string>;
        }>;
      };

      expect(writtenHistory.projects).toHaveLength(1);
      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({
          path: '/new/project',
          name: 'project',
          lastSelectedAspects: ['eslint', 'prettier'],
        }),
      );
    });

    it('should overwrite previously stored aspects', () => {
      const history = {
        projects: [
          {
            path: '/some/project',
            name: 'Some',
            lastAudited: 'date',
            lastSelectedAspects: ['old-aspect-1', 'old-aspect-2'],
          },
        ],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      saveSelectedAspects('/some/project', ['new-aspect']);

      const calls = mocks.fs.writeFileSync.mock.calls;
      if (!calls[0]) throw new Error('writeFileSync not called');
      const writtenArgument = calls[0][1] as string;
      const writtenHistory = JSON.parse(writtenArgument) as {
        projects: ReadonlyArray<{
          path: string;
          lastSelectedAspects?: ReadonlyArray<string>;
        }>;
      };

      expect(writtenHistory.projects[0]).toEqual(
        expect.objectContaining({
          path: '/some/project',
          lastSelectedAspects: ['new-aspect'],
        }),
      );
    });
  });

  describe('getProjectChoices', () => {
    it('should format choices correctly', () => {
      const now = new Date('2023-01-02T12:00:00Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const projects = [
        { path: '/p1', name: 'Just Now', lastAudited: '2023-01-02T11:59:00Z' }, // 1 min ago
        { path: '/p2', name: 'Hours Ago', lastAudited: '2023-01-02T09:00:00Z' }, // 3 hours ago
        { path: '/p3', name: 'Yesterday', lastAudited: '2023-01-01T10:00:00Z' }, // > 24h
        { path: '/p4', name: 'Days Ago', lastAudited: '2022-12-25T12:00:00Z' },
      ];

      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify({ projects }));

      const choices = getProjectChoices();

      expect(choices).toHaveLength(4);

      const c0 = choices[0];
      const c1 = choices[1];
      const c2 = choices[2];
      const c3 = choices[3];

      if (!c0 || !c1 || !c2 || !c3) {
        throw new Error('Choices missing');
      }

      expect(c0.name).toContain('just now');
      expect(c1.name).toContain('hours ago');
      expect(c2.name).toContain('yesterday');
      expect(c3.name).toContain('days ago');

      vi.useRealTimers();
    });
  });

  describe('findLocalProjectByRepo', () => {
    let cwdSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      mocks.detectRepoFromGitRemote.mockReset();
      cwdSpy = vi.spyOn(process, 'cwd') as unknown as ReturnType<typeof vi.fn>;
    });

    afterEach(() => {
      cwdSpy.mockRestore();
    });

    it('should return cwd when it matches the target repo', () => {
      cwdSpy.mockReturnValue('/current/working/dir');
      mocks.detectRepoFromGitRemote.mockReturnValue({ owner: 'my-owner', repo: 'my-repo' });

      const result = findLocalProjectByRepo('my-owner', 'my-repo');

      expect(result).toBe('/current/working/dir');
      expect(mocks.detectRepoFromGitRemote).toHaveBeenCalledWith('/current/working/dir');
    });

    it('should match case-insensitively', () => {
      cwdSpy.mockReturnValue('/current/working/dir');
      mocks.detectRepoFromGitRemote.mockReturnValue({ owner: 'My-Owner', repo: 'My-Repo' });

      const result = findLocalProjectByRepo('my-owner', 'my-repo');

      expect(result).toBe('/current/working/dir');
    });

    it('should search project history when cwd does not match', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.detectRepoFromGitRemote
        .mockImplementationOnce((): never => {
          throw new Error('not a git repo');
        })
        .mockReturnValueOnce({ owner: 'target-owner', repo: 'target-repo' });

      const history = {
        projects: [{ path: '/projects/target', name: 'target', lastAudited: 'date' }],
      };
      // First call to existsSync is for history file (loadHistory), second is for project path
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      const result = findLocalProjectByRepo('target-owner', 'target-repo');

      expect(result).toBe('/projects/target');
    });

    it('should return undefined when no match is found', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.detectRepoFromGitRemote.mockImplementation((): never => {
        throw new Error('not a git repo');
      });

      mocks.fs.existsSync.mockReturnValue(false);

      const result = findLocalProjectByRepo('unknown-owner', 'unknown-repo');

      expect(result).toBeUndefined();
    });

    it('should skip history entries where the directory no longer exists', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.detectRepoFromGitRemote
        .mockImplementationOnce((): never => {
          throw new Error('not a git repo');
        })
        .mockReturnValueOnce({ owner: 'target-owner', repo: 'target-repo' });

      const history = {
        projects: [
          { path: '/deleted/project', name: 'deleted', lastAudited: 'date' },
          { path: '/valid/project', name: 'valid', lastAudited: 'date' },
        ],
      };

      // existsSync: true for history file, false for deleted path, true for valid path
      mocks.fs.existsSync
        .mockReturnValueOnce(true) // loadHistory: history file exists
        .mockReturnValueOnce(false) // /deleted/project does not exist
        .mockReturnValueOnce(true); // /valid/project exists
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      const result = findLocalProjectByRepo('target-owner', 'target-repo');

      expect(result).toBe('/valid/project');
      // detectRepoFromGitRemote called for cwd + /valid/project (skips /deleted/project)
      expect(mocks.detectRepoFromGitRemote).toHaveBeenCalledTimes(2);
    });
  });

  describe('findLocalProjectByGitlabRepo', () => {
    let cwdSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      mocks.execFileSync.mockReset();
      cwdSpy = vi.spyOn(process, 'cwd') as unknown as ReturnType<typeof vi.fn>;
    });

    afterEach(() => {
      cwdSpy.mockRestore();
    });

    it('returns cwd when both host and project path match', () => {
      cwdSpy.mockReturnValue('/current/working/dir');
      mocks.execFileSync.mockReturnValue('https://gitlab.com/my-group/my-project.git\n');

      const result = findLocalProjectByGitlabRepo('https://gitlab.com', 'my-group/my-project');

      expect(result).toBe('/current/working/dir');
    });

    it('does not match a same-named project on a different GitLab host', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.execFileSync.mockReturnValue('https://gitlab.com/group/project.git\n');
      mocks.fs.existsSync.mockReturnValue(false);

      const result = findLocalProjectByGitlabRepo('https://gitlab.example.com', 'group/project');

      expect(result).toBeUndefined();
    });

    it('searches project history when cwd does not match', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.execFileSync
        .mockImplementationOnce((): never => {
          throw new Error('not a git repo');
        })
        .mockReturnValueOnce('https://gitlab.example.com/target-group/target-project.git\n');

      const history = {
        projects: [{ path: '/projects/target', name: 'target', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      const result = findLocalProjectByGitlabRepo(
        'https://gitlab.example.com',
        'target-group/target-project',
      );

      expect(result).toBe('/projects/target');
    });
  });

  describe('findLocalProjectByBitbucketRepo', () => {
    let cwdSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      mocks.execFileSync.mockReset();
      cwdSpy = vi.spyOn(process, 'cwd') as unknown as ReturnType<typeof vi.fn>;
    });

    afterEach(() => {
      cwdSpy.mockRestore();
    });

    it('returns cwd when both workspace and repo slug match', () => {
      cwdSpy.mockReturnValue('/current/working/dir');
      mocks.execFileSync.mockReturnValue('https://bitbucket.org/my-workspace/my-repo.git\n');

      const result = findLocalProjectByBitbucketRepo('my-workspace', 'my-repo');

      expect(result).toBe('/current/working/dir');
    });

    it('does not match a same-named repo in a different workspace', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.execFileSync.mockReturnValue('https://bitbucket.org/workspace-a/repo.git\n');
      mocks.fs.existsSync.mockReturnValue(false);

      const result = findLocalProjectByBitbucketRepo('workspace-b', 'repo');

      expect(result).toBeUndefined();
    });

    it('searches project history when cwd does not match', () => {
      cwdSpy.mockReturnValue('/other/dir');
      mocks.execFileSync
        .mockImplementationOnce((): never => {
          throw new Error('not a git repo');
        })
        .mockReturnValueOnce('https://bitbucket.org/target-workspace/target-repo.git\n');

      const history = {
        projects: [{ path: '/projects/target', name: 'target', lastAudited: 'date' }],
      };
      mocks.fs.existsSync.mockReturnValue(true);
      mocks.fs.readFileSync.mockReturnValue(JSON.stringify(history));

      const result = findLocalProjectByBitbucketRepo('target-workspace', 'target-repo');

      expect(result).toBe('/projects/target');
    });
  });
});
