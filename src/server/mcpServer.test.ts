import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMcpServer, type McpServerOptions } from './mcpServer';
import { type AiService } from '../services/AiService';
import { type AspectId } from '../types';

interface ListedIssue {
  readonly id: string;
  readonly aspectId: string;
  readonly severity: string;
  readonly message: string;
  readonly filePath?: string;
  readonly line?: number;
}

describe('MCP server', () => {
  let projectPath: string;
  let client: Client;

  const connect = async (options: Partial<McpServerOptions> = {}): Promise<void> => {
    const server = createMcpServer({ defaultProjectPath: projectPath, ...options });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  };

  const call = async (
    name: string,
    toolArguments: Record<string, unknown> = {},
  ): Promise<CallToolResult> =>
    (await client.callTool({ name, arguments: toolArguments })) as CallToolResult;

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed JSON test helper
  const parse = <T>(result: CallToolResult): T => {
    const [content] = result.content;
    if (content?.type !== 'text') {
      throw new Error('Expected a text result');
    }
    return JSON.parse(content.text) as T;
  };

  const textOf = (result: CallToolResult): string => {
    const [content] = result.content;
    return content?.type === 'text' ? content.text : '';
  };

  beforeEach(async () => {
    projectPath = await mkdtemp(path.join(os.tmpdir(), 'mcp-server-'));
    await writeFile(
      path.join(projectPath, 'package.json'),
      JSON.stringify({ name: 'mcp-fixture', version: '1.0.0' }),
    );
    await writeFile(
      path.join(projectPath, 'index.js'),
      '// TODO: replace this stub\n// FIXME: handle errors\nexport const value = 1;\n',
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await client.close();
    await rm(projectPath, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('lists its tools', async () => {
    await connect();

    const { tools } = await client.listTools();

    expect(
      tools.map((tool) => tool.name).toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(['explain_issue', 'list_issues', 'query_codebase', 'run_audit', 'suggest_fix']);
  });

  it('runs an audit, lists and explains its issues', async () => {
    await connect();

    const summary = parse<{ readonly projectName: string; readonly issueCount: number }>(
      await call('run_audit', { aspectIds: ['todo-comments'], shouldUseCache: false }),
    );
    expect(summary.projectName).toBe('mcp-fixture');
    expect(summary.issueCount).toBe(2);

    const listed = parse<{ readonly total: number; readonly issues: Array<ListedIssue> }>(
      await call('list_issues'),
    );
    expect(listed.total).toBe(2);
    expect(listed.issues.map((issue) => issue.severity)).toEqual(['medium', 'low']);

    const filtered = parse<{ readonly total: number }>(
      await call('list_issues', { severity: 'medium' }),
    );
    expect(filtered.total).toBe(1);

    const [first] = listed.issues;
    const explained = parse<{ readonly id: string; readonly code?: string }>(
      await call('explain_issue', { issueId: first?.id }),
    );
    expect(explained.id).toBe(first?.id);
    expect(explained.code).toContain('FIXME: handle errors');
  });

  it('reports a missing audit and unknown issue ids as tool errors', async () => {
    await connect();

    const beforeAudit = await call('list_issues');
    expect(beforeAudit.isError).toBe(true);
    expect(textOf(beforeAudit)).toContain('Call run_audit first');

    await call('run_audit', { aspectIds: ['todo-comments'], shouldUseCache: false });
    const unknown = await call('explain_issue', { issueId: 'nope' });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('Unknown issue id');
  });

  it('reports audit failures as tool errors', async () => {
    await connect();

    const result = await call('run_audit', { aspectIds: ['no-such-aspect'] });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Unknown or unavailable aspect id(s): no-such-aspect');
  });

  it('requires an AI provider for query_codebase and suggest_fix', async () => {
    await connect();

    const query = await call('query_codebase', { question: 'What does index.js export?' });
    const fix = await call('suggest_fix', { issueId: 'any' });

    expect(query.isError).toBe(true);
    expect(fix.isError).toBe(true);
    expect(textOf(query)).toContain('needs an AI provider');
  });

  it('gives identical issues in one file distinct ids', async () => {
    const duplicate = { severity: 'low' as const, message: 'TODO found', filePath: 'index.js' };
    const audit: McpServerOptions['audit'] = vi.fn(async () => ({
      projectName: 'mcp-fixture',
      timestamp: '2026-01-01T00:00:00',
      overallScore: 90,
      isPullRequestMode: false,
      aspects: [
        {
          aspectId: 'todo-comments' as AspectId,
          aspectName: 'TODO Comments',
          score: 90,
          summary: '2 markers',
          details: '',
          issues: [
            { ...duplicate, line: 1 },
            { ...duplicate, line: 2 },
          ],
        },
      ],
    }));
    await connect({ audit });

    await call('run_audit');
    const { issues } = parse<{ readonly issues: Array<ListedIssue> }>(await call('list_issues'));
    const [first, second] = issues;

    expect(new Set(issues.map((issue) => issue.id)).size).toBe(2);
    expect(second?.id).toBe(`${first?.id ?? ''}-2`);
    const explained = parse<{ readonly line: number }>(
      await call('explain_issue', { issueId: second?.id }),
    );
    expect(explained.line).toBe(2);
  });

  it('reports failed aspects and flags the audit as incomplete', async () => {
    const audit: McpServerOptions['audit'] = vi.fn(async () => ({
      projectName: 'mcp-fixture',
      timestamp: '2026-01-01T00:00:00',
      overallScore: 100,
      isPullRequestMode: false,
      aspects: [
        {
          aspectId: 'todo-comments' as AspectId,
          aspectName: 'TODO Comments',
          score: 100,
          summary: 'No markers',
          details: '',
          issues: [],
        },
      ],
      failedAspects: [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out after 60s',
          isTimeout: true,
        },
      ],
    }));
    await connect({ audit });

    const summary = parse<{
      readonly isIncomplete: boolean;
      readonly failedAspects: ReadonlyArray<Record<string, unknown>>;
      readonly hint: string;
    }>(await call('run_audit'));

    expect(summary.isIncomplete).toBe(true);
    expect(summary.failedAspects).toEqual([
      {
        aspectId: 'secrets',
        aspectName: 'Secrets',
        reason: 'Timed out after 60s',
        isTimeout: true,
      },
    ]);
    expect(summary.hint).toContain('The audit is incomplete');
  });

  it('marks an audit without failures as complete', async () => {
    await connect();

    const summary = parse<{ readonly isIncomplete: boolean; readonly failedAspects?: unknown }>(
      await call('run_audit', { aspectIds: ['todo-comments'], shouldUseCache: false }),
    );

    expect(summary.isIncomplete).toBe(false);
    expect(summary.failedAspects).toBeUndefined();
  });

  // Builds a real codebase index twice (about 1.3s alone): the 5s default is too tight on a busy machine.
  it('rebuilds the codebase index on request and after an audit', async () => {
    const generate = vi
      .fn<AiService['generate']>()
      .mockResolvedValue(JSON.stringify({ answer: 'ok', references: [], confidence: 'low' }));
    const aiService: AiService = {
      generate,
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn(async () => []),
    };
    const audit: McpServerOptions['audit'] = vi.fn(async () => ({
      projectName: 'mcp-fixture',
      timestamp: '2026-01-01T00:00:00',
      overallScore: 100,
      isPullRequestMode: false,
      aspects: [],
    }));
    await connect({ aiService, audit });
    const lastPrompt = (): string => generate.mock.lastCall?.[0] ?? '';
    const question = { question: 'Which modules exist?' };

    await call('query_codebase', question);
    await writeFile(path.join(projectPath, 'added.js'), 'export const added = 1;\n');

    await call('query_codebase', question);
    expect(lastPrompt()).not.toContain('added.js');

    await call('query_codebase', { ...question, shouldRefreshIndex: true });
    expect(lastPrompt()).toContain('added.js');

    await writeFile(path.join(projectPath, 'later.js'), 'export const later = 1;\n');
    await call('run_audit');
    await call('query_codebase', question);
    expect(lastPrompt()).toContain('later.js');
    // Four index builds and an audit: well under a second alone, but slow on a loaded CI runner.
  }, 30_000);

  it('answers questions and suggests fixes with an AI provider', async () => {
    const generate = vi
      .fn<AiService['generate']>()
      .mockResolvedValueOnce(
        JSON.stringify({
          answer: 'index.js exports value.',
          references: [{ filePath: 'index.js', reason: 'declares value' }],
          confidence: 'high',
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          suggestions: [
            {
              issueIndex: 0,
              originalCode: '// FIXME: handle errors',
              suggestedCode: 'try { run(); } catch (error) { report(error); }',
              explanation: 'Handle the error instead of leaving a FIXME.',
            },
          ],
        }),
      );
    const aiService: AiService = {
      generate,
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn(async () => []),
    };
    const audit: McpServerOptions['audit'] = vi.fn(async () => ({
      projectName: 'mcp-fixture',
      timestamp: '2026-01-01T00:00:00',
      overallScore: 90,
      isPullRequestMode: false,
      aspects: [
        {
          aspectId: 'todo-comments' as AspectId,
          aspectName: 'TODO Comments',
          score: 90,
          summary: '1 marker',
          details: '',
          issues: [
            { severity: 'medium' as const, message: 'FIXME found', filePath: 'index.js', line: 2 },
          ],
        },
      ],
    }));
    await connect({ aiService, audit });

    const answer = parse<{ readonly answer: string }>(
      await call('query_codebase', { question: 'What does index.js export?' }),
    );
    expect(answer.answer).toBe('index.js exports value.');

    await call('run_audit');
    const [issue] = parse<{ readonly issues: Array<ListedIssue> }>(
      await call('list_issues'),
    ).issues;
    const suggestions = parse<Array<{ readonly suggestedCode: string }>>(
      await call('suggest_fix', { issueId: issue?.id }),
    );
    expect(suggestions[0]?.suggestedCode).toContain('catch (error)');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath, shouldUseCache: true, aiService }),
    );
  }, 20_000);
});
