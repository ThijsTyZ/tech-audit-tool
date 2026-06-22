import { describe, it, expect, vi } from 'vitest';

import { AngularBestPracticesAspect } from './AngularBestPracticesAspect';
import { type AiService, type AuditContext } from '../../types';

describe('AngularBestPracticesAspect', () => {
  const aspect = new AngularBestPracticesAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    aiService?: AiService,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
      ...(aiService ? { aiService } : {}),
    }) as unknown as AuditContext;

  it('should skip non-Angular projects', async () => {
    const context = mockContext(['src/index.ts', 'package.json'], { 'package.json': '{}' });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('Angular not found');
  });

  it('should flag a subscription without cleanup in a component', async () => {
    const context = mockContext(['src/app/foo.component.ts', 'package.json'], {
      'package.json': JSON.stringify({ dependencies: { '@angular/core': '^18.0.0' } }),
      'src/app/foo.component.ts': `
import { Component, ChangeDetectionStrategy } from '@angular/core';

@Component({ selector: 'app-foo', changeDetection: ChangeDetectionStrategy.OnPush })
export class FooComponent {
  ngOnInit() {
    this.data$.subscribe((value) => console.log(value));
  }
}`,
    });

    const result = await aspect.run(context);

    expect(result.issues.some((issue) => issue.message.includes('memory leak'))).toBe(true);
    expect(result.score).toBeLessThan(100);
  });

  it('should not flag a subscription that uses the async pipe pattern or cleanup', async () => {
    const context = mockContext(['src/app/bar.component.ts', 'package.json'], {
      'package.json': JSON.stringify({ dependencies: { '@angular/core': '^18.0.0' } }),
      'src/app/bar.component.ts': `
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

@Component({ selector: 'app-bar', changeDetection: ChangeDetectionStrategy.OnPush })
export class BarComponent {
  ngOnInit() {
    this.data$.pipe(takeUntilDestroyed()).subscribe((value) => console.log(value));
  }
}`,
    });

    const result = await aspect.run(context);

    expect(result.issues.some((issue) => issue.message.includes('memory leak'))).toBe(false);
  });

  it('should flag a component without OnPush change detection', async () => {
    const context = mockContext(['src/app/baz.component.ts', 'package.json'], {
      'package.json': JSON.stringify({ dependencies: { '@angular/core': '^18.0.0' } }),
      'src/app/baz.component.ts': `
import { Component } from '@angular/core';

@Component({ selector: 'app-baz' })
export class BazComponent {}`,
    });

    const result = await aspect.run(context);

    expect(result.issues.some((issue) => issue.message.includes('OnPush'))).toBe(true);
  });

  it('should incorporate AI insights when an AI service is available', async () => {
    const aiService: AiService = {
      generate: vi.fn().mockResolvedValue(
        JSON.stringify({
          insights: [
            {
              severity: 'high',
              message: 'Service is provided in root but never used.',
              filePath: 'src/app/qux.service.ts',
              recommendation: 'Remove the unused service or scope it appropriately.',
            },
          ],
        }),
      ),
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn().mockResolvedValue(['claude']),
    };

    const context = mockContext(
      ['src/app/qux.service.ts', 'package.json'],
      {
        'package.json': JSON.stringify({ dependencies: { '@angular/core': '^18.0.0' } }),
        'src/app/qux.service.ts': `
import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class QuxService {}`,
      },
      aiService,
    );

    const result = await aspect.run(context);

    expect(aiService.generate).toHaveBeenCalled();
    expect(result.issues.some((issue) => issue.message.includes('[AI]'))).toBe(true);
  });
});
