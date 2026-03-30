import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditConfig } from '../types';
import { filterAspectsByConfig } from './shared';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

describe('filterAspectsByConfig', () => {
  const allAspectIds: ReadonlyArray<AspectId> = [
    makeAspectId('typescript'),
    makeAspectId('eslint'),
    makeAspectId('secrets'),
    makeAspectId('todo-comments'),
    makeAspectId('prettier'),
  ];

  it('returns all aspects when no config.aspects is defined', () => {
    const config: AuditConfig = {};
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });

  it('filters to only enabled aspects', () => {
    const config: AuditConfig = {
      aspects: { enabled: ['typescript', 'eslint'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([makeAspectId('typescript'), makeAspectId('eslint')]);
  });

  it('removes disabled aspects', () => {
    const config: AuditConfig = {
      aspects: { disabled: ['todo-comments'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([
      makeAspectId('typescript'),
      makeAspectId('eslint'),
      makeAspectId('secrets'),
      makeAspectId('prettier'),
    ]);
  });

  it('applies both enabled and disabled filters', () => {
    const config: AuditConfig = {
      aspects: {
        enabled: ['typescript', 'eslint', 'secrets'],
        disabled: ['secrets'],
      },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([makeAspectId('typescript'), makeAspectId('eslint')]);
  });

  it('returns empty array when enabled list has no matching aspects', () => {
    const config: AuditConfig = {
      aspects: { enabled: ['non-existent'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([]);
  });

  it('returns all aspects when enabled list is empty', () => {
    const config: AuditConfig = {
      aspects: { enabled: [] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });

  it('returns all aspects when disabled list is empty', () => {
    const config: AuditConfig = {
      aspects: { disabled: [] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });
});
