import { describe, expect, it } from 'vitest';

import { findLineInFile, findLineOfJsonKey } from './lineFinder';

const sampleTsconfig = `{
  "compilerOptions": {
    "target": "ES5",
    "strict": false
  }
}`;

describe('findLineInFile', () => {
  it('should return the 1-based line number of the first match', () => {
    expect(findLineInFile(sampleTsconfig, 'target')).toBe(3);
  });

  it('should return undefined when the text is not found', () => {
    expect(findLineInFile(sampleTsconfig, 'doesNotExist')).toBeUndefined();
  });

  it('should find a match on the first line', () => {
    expect(findLineInFile(sampleTsconfig, '{')).toBe(1);
  });
});

describe('findLineOfJsonKey', () => {
  it('should find the line where a JSON key is declared', () => {
    expect(findLineOfJsonKey(sampleTsconfig, 'strict')).toBe(4);
  });

  it('should find nested keys', () => {
    expect(findLineOfJsonKey(sampleTsconfig, 'compilerOptions')).toBe(2);
  });

  it('should return undefined for a missing key', () => {
    expect(findLineOfJsonKey(sampleTsconfig, 'noEmit')).toBeUndefined();
  });

  it('should not match a key name appearing as a plain value', () => {
    const content = '{\n  "description": "strict mode",\n  "strict": true\n}';
    expect(findLineOfJsonKey(content, 'strict')).toBe(3);
  });
});
