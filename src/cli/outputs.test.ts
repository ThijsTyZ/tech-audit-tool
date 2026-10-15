import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CliOptions, type ProjectInfo } from './options';
import { writeBadgeFile } from './outputs';
import { type AuditResult } from '../types';

describe('writeBadgeFile', () => {
  const result: AuditResult = {
    projectName: 'tech-audit-tool',
    timestamp: '2026-01-01T00:00:00.000Z',
    overallScore: 82,
    aspects: [],
  };
  const project: ProjectInfo = { name: 'web app', path: '/repo/web', isRoot: false };
  let outputDirectory = '';

  beforeEach(async () => {
    outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'badge-output-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await fs.rm(outputDirectory, { recursive: true, force: true });
  });

  it('writes both the shields.io JSON and the SVG badge when both paths are set', async () => {
    const options = {
      badgeOutput: path.join(outputDirectory, 'badge.json'),
      badgeSvgOutput: path.join(outputDirectory, 'badge.svg'),
    } as CliOptions;

    await writeBadgeFile(result, project, 1, options);

    const jsonContent = await fs.readFile(path.join(outputDirectory, 'badge.json'));
    const json = JSON.parse(jsonContent.toString()) as Record<string, unknown>;
    expect(json['message']).toBe('82/100');
    const svg = await fs.readFile(path.join(outputDirectory, 'badge.svg'), 'utf8');
    expect(svg).toContain('aria-label="tech-audit: 82/100"');
  });

  it('writes only the SVG badge when only --badge-svg-output is set', async () => {
    const options = { badgeSvgOutput: path.join(outputDirectory, 'badge.svg') } as CliOptions;

    await writeBadgeFile(result, project, 1, options);

    await expect(fs.readdir(outputDirectory)).resolves.toEqual(['badge.svg']);
  });

  it('suffixes badge paths with the project name in a multi-project run', async () => {
    const options = { badgeSvgOutput: path.join(outputDirectory, 'badge.svg') } as CliOptions;

    await writeBadgeFile(result, project, 2, options);

    await expect(fs.readdir(outputDirectory)).resolves.toEqual(['badge-web-app.svg']);
  });

  it('writes nothing when no badge path is set', async () => {
    await writeBadgeFile(result, project, 1, {} as CliOptions);

    await expect(fs.readdir(outputDirectory)).resolves.toEqual([]);
  });
});
