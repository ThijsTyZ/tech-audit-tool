import { describe, expect, it } from 'vitest';

import { type CodebaseIndex, type ModuleFacts } from './CodebaseIndex';
import {
  answerCodebaseQuestion,
  formatQueryAnswerAsMarkdown,
  rankModulesForQuestion,
} from './CodebaseQuery';
import { type AiService } from '../services/AiService';

function createModule(filePath: string, overrides: Partial<ModuleFacts> = {}): ModuleFacts {
  return {
    filePath,
    lineCount: 10,
    exports: [],
    internalImports: [],
    packageImports: [],
    importedBy: [],
    unusedExports: [],
    components: [],
    hooks: [],
    apiCalls: [],
    ...overrides,
  };
}

const index: CodebaseIndex = {
  modules: [
    createModule('src/components/UserList.tsx', {
      exports: ['UserList'],
      components: ['UserList'],
      apiCalls: [
        { callee: 'fetch', line: 7, isErrorHandled: false, enclosingFunction: 'UserList' },
      ],
    }),
    createModule('src/components/SafeList.tsx', {
      exports: ['SafeList'],
      components: ['SafeList'],
      apiCalls: [{ callee: 'fetch', line: 5, isErrorHandled: true }],
    }),
    createModule('src/utils/format.ts', { exports: ['formatDate'], unusedExports: ['formatDate'] }),
    createModule('src/billing/invoice.ts', { exports: ['createInvoice'] }),
  ],
  circularDependencies: [],
};

const fileContents: Readonly<Record<string, string>> = {
  'src/components/UserList.tsx': "export function UserList() {\n  fetch('/api/users');\n}",
  'src/components/SafeList.tsx': 'export function SafeList() {}',
  'src/utils/format.ts': 'export const formatDate = () => "";',
  'src/billing/invoice.ts': 'export const createInvoice = () => ({});',
};

async function readFile(filePath: string): Promise<string> {
  const content = fileContents[filePath];
  if (content === undefined) throw new Error('not found');
  return content;
}

function createMockAiService(response: string): {
  readonly aiService: AiService;
  readonly prompts: Array<string>;
} {
  const prompts: Array<string> = [];
  return {
    prompts,
    aiService: {
      generate: async (prompt: string): Promise<string> => {
        prompts.push(prompt);
        return response;
      },
      setModel: () => undefined,
      setEffort: () => undefined,
      getAvailableModels: async () => [],
    },
  };
}

describe('rankModulesForQuestion', () => {
  it('puts components with unhandled API calls first for an error-handling question', () => {
    const ranked = rankModulesForQuestion(
      'Which components call APIs without error handling?',
      index,
    );

    expect(ranked[0]?.module.filePath).toBe('src/components/UserList.tsx');
    expect(ranked.map((entry) => entry.module.filePath)).not.toContain('src/billing/invoice.ts');
  });

  it('puts components with handled API calls first when asking which calls handle errors', () => {
    const ranked = rankModulesForQuestion('Which components handle API errors?', index);
    expect(ranked[0]?.module.filePath).toBe('src/components/SafeList.tsx');
  });

  it('matches literal names and paths from the question', () => {
    const ranked = rankModulesForQuestion('Where is createInvoice defined?', index);
    expect(ranked[0]?.module.filePath).toBe('src/billing/invoice.ts');
  });

  it('surfaces modules with unused exports for a dead-code question', () => {
    const ranked = rankModulesForQuestion('Which exports are unused?', index);
    expect(ranked[0]?.module.filePath).toBe('src/utils/format.ts');
  });
});

describe('answerCodebaseQuestion', () => {
  it('grounds the prompt in the structural index and relevant source', async () => {
    const { aiService, prompts } = createMockAiService(
      JSON.stringify({ answer: 'UserList', references: [], confidence: 'high' }),
    );

    const result = await answerCodebaseQuestion(
      'Which components call APIs without error handling?',
      index,
      aiService,
      readFile,
    );

    const [prompt] = prompts;
    expect(prompt).toContain('fetch@L7 (UNHANDLED in UserList)');
    expect(prompt).toContain('fetch@L5 (handled)');
    expect(prompt).toContain(
      '### src/components/UserList.tsx\n```\n   1  export function UserList()',
    );
    expect(result.inspectedFiles[0]).toBe('src/components/UserList.tsx');
    expect(result.inspectedFiles).not.toContain('src/billing/invoice.ts');
  });

  it('keeps valid references and drops hallucinated files', async () => {
    const responseJson = JSON.stringify({
      answer: '`UserList` calls `fetch` without handling failures.',
      references: [
        { filePath: './src/components/UserList.tsx', line: 7, reason: 'unhandled fetch' },
        { filePath: 'src/components/Ghost.tsx', line: 3, reason: 'made up' },
      ],
      confidence: 'high',
    });
    const { aiService } = createMockAiService(`\`\`\`json\n${responseJson}\n\`\`\``);

    const result = await answerCodebaseQuestion(
      'Which components fail?',
      index,
      aiService,
      readFile,
    );

    expect(result.answer).toBe('`UserList` calls `fetch` without handling failures.');
    expect(result.confidence).toBe('high');
    expect(result.references).toEqual([
      { filePath: 'src/components/UserList.tsx', line: 7, reason: 'unhandled fetch' },
    ]);
    expect(result.droppedReferenceCount).toBe(1);
  });

  it('drops malformed reference entries instead of throwing', async () => {
    const { aiService } = createMockAiService(
      JSON.stringify({
        answer: 'x',
        references: [null, 'src/components/UserList.tsx', { filePath: 'src/utils/format.ts' }],
      }),
    );

    const result = await answerCodebaseQuestion('Anything?', index, aiService, readFile);

    expect(result.references).toEqual([{ filePath: 'src/utils/format.ts', reason: '' }]);
    expect(result.droppedReferenceCount).toBe(2);
  });

  it('keeps circular dependencies within the index budget', async () => {
    const { aiService, prompts } = createMockAiService('{"answer": "x"}');
    const cycleHeavyIndex: CodebaseIndex = {
      modules: [createModule('src/a.ts')],
      circularDependencies: Array.from({ length: 50 }, (_unused, cycleIndex) => [
        `src/cycle${cycleIndex.toString()}/a.ts`,
        `src/cycle${cycleIndex.toString()}/b.ts`,
      ]),
    };

    await answerCodebaseQuestion('Anything circular?', cycleHeavyIndex, aiService, readFile, {
      indexCharacterBudget: 500,
    });

    const [prompt = ''] = prompts;
    const indexSection = prompt.slice(
      prompt.indexOf('STRUCTURAL INDEX'),
      prompt.indexOf('SOURCE OF THE MOST RELEVANT FILES'),
    );
    expect(indexSection.length).toBeLessThan(800);
    expect(indexSection).toMatch(/… \d+ more cycle\(s\) omitted for brevity/);
  });

  it('falls back to the raw text with low confidence when the AI does not return JSON', async () => {
    const { aiService } = createMockAiService('I could not determine that.');

    const result = await answerCodebaseQuestion('Anything?', index, aiService, readFile);

    expect(result.answer).toBe('I could not determine that.');
    expect(result.confidence).toBe('low');
    expect(result.references).toEqual([]);
  });

  it('caps the number of source files sent to the AI', async () => {
    const { aiService, prompts } = createMockAiService('{"answer": "x"}');

    const result = await answerCodebaseQuestion(
      'Which components call APIs?',
      index,
      aiService,
      readFile,
      { maxSourceFiles: 1 },
    );

    expect(result.inspectedFiles).toHaveLength(1);
    const sourceHeadings = prompts[0]?.match(/^### .+$/gm) ?? [];
    expect(sourceHeadings).toEqual([`### ${result.inspectedFiles[0] ?? ''}`]);
    expect(result.confidence).toBe('low');
  });
});

describe('formatQueryAnswerAsMarkdown', () => {
  it('renders the answer, confidence, references, and dropped count', () => {
    const markdown = formatQueryAnswerAsMarkdown({
      question: 'Which components call APIs without error handling?',
      answer: 'Only `UserList`.',
      references: [
        { filePath: 'src/components/UserList.tsx', line: 7, reason: 'unhandled fetch' },
        { filePath: 'src/api/client.ts', reason: '' },
      ],
      confidence: 'medium',
      droppedReferenceCount: 2,
      inspectedFiles: [],
    });

    expect(markdown).toContain('## Which components call APIs without error handling?');
    expect(markdown).toContain('**Confidence:** medium');
    expect(markdown).toContain('- `src/components/UserList.tsx:7` — unhandled fetch');
    expect(markdown).toContain('- `src/api/client.ts`\n');
    expect(markdown).toContain('_2 reference(s) to unknown files were dropped._');
  });
});
