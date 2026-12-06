import { describe, expect, it } from 'vitest';

import { ActionsSecurityAspect } from './ActionsSecurityAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AuditContext, type AuditIssue } from '../../types';

const aspect = new ActionsSecurityAspect();
const sha = 'b4ffde65f46336ab88eb53be808477a3936bae11';

function contextWith(
  fileContents: Readonly<Record<string, string>>,
  overrides: Partial<AuditContext> = {},
): AuditContext {
  return createFakeAuditContext({ fileContents, overrides });
}

async function issuesFor(workflow: string): Promise<ReadonlyArray<AuditIssue>> {
  const result = await aspect.run(contextWith({ '.github/workflows/ci.yml': workflow }));
  return result.issues;
}

/** A workflow that follows every rule: pinned actions, read-only token, no injection. */
const cleanWorkflow = `name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${sha} # v4
      - uses: actions/setup-node@${sha} # v4
        with:
          node-version: 22
      - uses: ./.github/actions/local
      - name: Greet
        env:
          TITLE: \${{ github.event.pull_request.title }}
        run: echo "$TITLE" && echo "PR \${{ github.event.pull_request.number }}"
      - name: Release check
        run: echo "\${{ contains(github.event.pull_request.title, 'release') }} \${{ github.event.issue.title == 'x' }}"
      - name: Parenthesised release check
        run: echo "\${{ (github.event.issue.title == 'release') }} \${{ ((contains(github.event.issue.title, 'release'))) }}"
      - uses: codecov/codecov-action@${sha} # v5
        with:
          token: \${{ secrets.CODECOV_TOKEN }}
`;

describe('ActionsSecurityAspect', () => {
  it('passes a workflow that follows every rule', async () => {
    const result = await aspect.run(contextWith({ '.github/workflows/ci.yml': cleanWorkflow }));

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('reports a project without workflows as clean', async () => {
    const result = await aspect.run(contextWith({ 'package.json': '{}' }));

    expect(result.score).toBe(100);
    expect(result.summary).toBe('No GitHub Actions workflows found.');
  });

  describe('unpinned actions', () => {
    it('flags tag and branch refs, third-party ones more severely', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: some-org/deploy-action@main
      - uses: docker://alpine:3.20
      - uses: some-org/tool@sha256
`);

      expect(issues.map((issue) => [issue.severity, issue.message])).toEqual([
        ['low', '`actions/checkout@v4` is not pinned to a full commit SHA'],
        ['medium', '`some-org/deploy-action@main` is not pinned to a full commit SHA'],
        ['medium', '`docker://alpine:3.20` is not pinned to a full commit SHA'],
        ['medium', '`some-org/tool@sha256` is not pinned to a full commit SHA'],
      ]);
      expect(issues.map((issue) => issue.line)).toEqual([7, 8, 9, 10]);
    });

    it('flags an unpinned reusable workflow and steps of a composite action', async () => {
      const workflowIssues = await issuesFor(`on: push
permissions: {}
jobs:
  call:
    uses: some-org/workflows/.github/workflows/build.yml@v1
`);
      const actionResult = await aspect.run(
        contextWith({
          'action.yml': `name: My action
runs:
  using: composite
  steps:
    - uses: some-org/setup@v2
    - uses: actions/cache@${sha}
`,
        }),
      );

      expect(workflowIssues.map((issue) => issue.message)).toEqual([
        '`some-org/workflows/.github/workflows/build.yml@v1` is not pinned to a full commit SHA',
      ]);
      expect(actionResult.issues.map((issue) => [issue.filePath, issue.line])).toEqual([
        ['action.yml', 5],
      ]);
    });

    it('points repeated identical steps at their own lines', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  first:
    runs-on: ubuntu-latest
    steps:
      - uses: some-org/tool@v1
  second:
    runs-on: ubuntu-latest
    steps:
      - uses: some-org/tool@v1
`);

      expect(issues.map((issue) => issue.line)).toEqual([7, 11]);
    });
  });

  describe('privileged workflows', () => {
    it('flags pull_request_target checking out the pull request head', async () => {
      const issues = await issuesFor(`on: pull_request_target
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${sha}
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - run: npm test
`);

      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ severity: 'critical', line: 10 });
    });

    it('allows pull_request_target that checks out the base branch', async () => {
      const issues = await issuesFor(`on:
  pull_request_target:
    types: [labeled]
permissions:
  pull-requests: write
jobs:
  label:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${sha}
`);

      expect(issues).toEqual([]);
    });

    it('does not flag a pull request head checkout in a pull_request workflow', async () => {
      const issues = await issuesFor(`on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${sha}
        with:
          ref: \${{ github.event.pull_request.head.sha }}
`);

      expect(issues).toEqual([]);
    });
  });

  describe('permissions', () => {
    it('flags missing permissions, listing the jobs without them', async () => {
      const issues = await issuesFor(`on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: npm ci
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - run: npm publish
`);

      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ severity: 'medium', line: 2 });
      expect(issues[0]?.message).toContain('`build`');
      expect(issues[0]?.message).not.toContain('`release`');
    });

    it('flags write-all at workflow and job level', async () => {
      const issues = await issuesFor(`on: push
permissions: write-all
jobs:
  build:
    runs-on: ubuntu-latest
    permissions: write-all
    steps:
      - run: npm ci
`);

      expect(issues.map((issue) => [issue.severity, issue.line])).toEqual([
        ['high', 2],
        ['high', 6],
      ]);
    });
  });

  describe('script injection', () => {
    it('flags array elements in index notation and braces inside quoted strings', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  log:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ github.event.commits[0].message }}"
      - run: |
          echo "\${{ format('Title: {0}}', github.event.issue.title) }}"
      - run: echo "\${{ github.event.pages.0.page_name }}"
      - run: echo "\${{ github.event.issue.title || 'none' }}"
      - run: echo "\${{ format('{0} {1}', github.event.issue.title, github.event.issue.number > 0) }}"
`);

      expect(issues.map((issue) => issue.line)).toEqual([7, 9, 10, 11, 12]);
      expect(issues[1]?.message).toBe(
        "Script injection: `format('Title: {0}}', github.event.issue.title)` is expanded into a script",
      );
    });

    it('flags untrusted event fields expanded in run and github-script', async () => {
      const issues = await issuesFor(`on: issues
permissions:
  issues: write
jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo "Title: \${{ github.event.issue.title }}"
          git checkout \${{ github.head_ref }}
      - uses: actions/github-script@${sha}
        with:
          script: console.log("\${{ github.event.comment.body }}")
`);

      expect(issues.map((issue) => [issue.severity, issue.line])).toEqual([
        ['high', 9],
        ['high', 10],
        ['high', 13],
      ]);
      expect(issues[0]?.message).toBe(
        'Script injection: `github.event.issue.title` is expanded into a script',
      );
    });
  });

  describe('secrets', () => {
    it('flags a secret printed in a script', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  debug:
    runs-on: ubuntu-latest
    steps:
      - run: echo "token=\${{ secrets.NPM_TOKEN }}"
`);

      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        severity: 'high',
        message: 'A secret is printed in a `run:` script',
        line: 7,
      });
    });

    it('flags a secret an unpinned action inherits from the job or workflow env', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
env:
  WORKFLOW_TOKEN: \${{ secrets.WORKFLOW_TOKEN }}
jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      TOKEN: \${{ secrets.DEPLOY_TOKEN }}
    steps:
      - uses: some-org/deploy@v3
  other:
    runs-on: ubuntu-latest
    steps:
      - uses: some-org/deploy@v3
`);

      expect(issues.map((issue) => [issue.severity, issue.line])).toEqual([
        ['medium', 11],
        ['high', 11],
        ['medium', 15],
        ['high', 15],
      ]);
    });

    it('points both findings of a step at its own line when the action repeats', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: some-org/deploy@v3
        with:
          key: \${{ secrets.KEY }}
      - uses: some-org/deploy@v3
`);

      expect(issues.map((issue) => [issue.severity, issue.line])).toEqual([
        ['medium', 7],
        ['high', 7],
        ['medium', 10],
      ]);
    });

    it('flags a secret passed to an unpinned third-party action', async () => {
      const issues = await issuesFor(`on: push
permissions: {}
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: some-org/deploy@v3
        with:
          api-key: \${{ secrets.DEPLOY_KEY }}
`);

      expect(issues.map((issue) => issue.severity)).toEqual(['medium', 'high']);
      expect(issues[1]?.message).toBe(
        'A secret is passed to `some-org/deploy@v3`, which is not pinned to a commit SHA',
      );
    });
  });

  describe('mutable checkouts of other repositories', () => {
    it('flags a composite action that checks out its own repository at main', async () => {
      const result = await aspect.run(
        contextWith({
          'action.yml': `name: Audit
runs:
  using: composite
  steps:
    - uses: actions/checkout@${sha}
      with:
        repository: some-org/tool
        ref: main
    - run: node tool/dist/cli.js
      shell: bash
`,
        }),
      );

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]).toMatchObject({
        severity: 'medium',
        message: 'Checks out `some-org/tool` at `main`, a ref that can move',
        line: 8,
      });
    });

    it('allows another repository at a commit SHA and the own repository', async () => {
      const issues = await issuesFor(`on: push
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${sha}
        with:
          repository: some-org/tool
          ref: ${sha}
      - uses: actions/checkout@${sha}
        with:
          repository: \${{ github.repository }}
`);

      expect(issues).toEqual([]);
    });
  });

  it('scores by severity and reports unreadable files in the details', async () => {
    const result = await aspect.run(
      contextWith({
        '.github/workflows/broken.yml': 'jobs: [unclosed',
        '.github/workflows/ci.yml': `on: push
permissions: write-all
jobs: {}
`,
      }),
    );

    expect(result.score).toBe(85);
    expect(result.details).toContain(
      '`.github/workflows/broken.yml`: could not be read or parsed.',
    );
  });

  it('only analyses changed workflow files in PR mode', async () => {
    const files = {
      '.github/workflows/ci.yml': 'on: push\npermissions: write-all\njobs: {}\n',
      '.github/workflows/release.yml': 'on: push\npermissions: write-all\njobs: {}\n',
    };
    const unchanged = await aspect.run(
      contextWith(files, {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/test/src/a.ts'],
      }),
    );
    const changed = await aspect.run(
      contextWith(files, {
        isPullRequestMode: true,
        // Like FileSystemAuditContext: absolute paths.
        getChangedFiles: async () => ['/test/.github/workflows/release.yml'],
      }),
    );

    expect(unchanged.summary).toBe('No GitHub Actions workflow changes in this PR.');
    expect(changed.issues.map((issue) => issue.filePath)).toEqual([
      '.github/workflows/release.yml',
    ]);
  });
});
