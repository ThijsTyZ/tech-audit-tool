import { describe, it, expect } from 'vitest';

import { LocalePitfallsAspect } from './LocalePitfallsAspect';
import { type AuditContext } from '../../types';

describe('LocalePitfallsAspect', () => {
  const aspect = new LocalePitfallsAspect();

  const mockContext = (
    files: ReadonlyArray<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  const mockPullRequestContext = (
    files: ReadonlyArray<string>,
    diffContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: true,
      readFile: async () => '',
      fileExists: async () => false,
      getChangedFiles: async () => [...files],
      getDiff: async (path: string) => diffContentMap[path] ?? '',
    }) as unknown as AuditContext;

  it('should detect a currency symbol concatenated to a value', async () => {
    const context = mockContext(['src/price.ts'], {
      'src/price.ts': "const label = '$' + amount;",
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Currency symbol');
  });

  it('should detect a currency symbol in a template literal', async () => {
    const context = mockContext(['src/price.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/price.ts': 'const label = `€${price}`;',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Currency symbol');
  });

  it('should detect a trailing currency symbol after an interpolation', async () => {
    const context = mockContext(['src/price.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/price.ts': 'const label = `${price} €`;',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Currency symbol');
  });

  it('should not flag adjacent template interpolations', async () => {
    const context = mockContext(['src/label.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/label.ts': 'const label = `${first}${last}`;',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect toFixed() on a monetary value', async () => {
    const context = mockContext(['src/cart.ts'], {
      'src/cart.ts': 'const displayPrice = totalPrice.toFixed(2);',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('toFixed');
    expect(result.issues[0]?.recommendation).toContain('Intl.NumberFormat');
  });

  it('should not flag toFixed() without a money context', async () => {
    const context = mockContext(['src/math.ts'], {
      'src/math.ts': 'const rounded = distanceInKilometers.toFixed(1);',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect manual date assembly from date-part getters', async () => {
    const context = mockContext(['src/date.ts'], {
      'src/date.ts':
        "const formatted = date.getDate() + '/' + (date.getMonth() + 1) + '/' + date.getFullYear();",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Date assembled manually');
  });

  it('should not flag a single date-part getter', async () => {
    const context = mockContext(['src/date.ts'], {
      'src/date.ts': 'const year = date.getFullYear();',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect a hardcoded date format in a format() method call', async () => {
    const context = mockContext(['src/date.ts'], {
      'src/date.ts': "const formatted = dayjs(value).format('DD/MM/YYYY');",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Hardcoded date format');
    expect(result.issues[0]?.severity).toBe('low');
  });

  it('should detect a hardcoded date format in a date-fns style format() call', async () => {
    const context = mockContext(['src/date.ts'], {
      'src/date.ts': "const formatted = format(value, 'dd-MM-yyyy');",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Hardcoded date format');
  });

  it('should detect the regex-based thousands separator hack', async () => {
    const context = mockContext(['src/number.ts'], {
      'src/number.ts': String.raw`const grouped = value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');`,
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('thousands separator');
  });

  it('should not flag Intl usage', async () => {
    const context = mockContext(['src/format.ts'], {
      'src/format.ts': [
        "const currencyFormatter = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });",
        'const priceLabel = currencyFormatter.format(totalPrice);',
        "const dateFormatter = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long' });",
        'const dateLabel = dateFormatter.format(date);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag toLocaleString-based formatting', async () => {
    const context = mockContext(['src/format.ts'], {
      'src/format.ts': [
        'const priceLabel = totalPrice.toLocaleString(locale);',
        'const dateLabel = date.toLocaleDateString(locale);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip comment lines', async () => {
    const context = mockContext(['src/price.ts'], {
      'src/price.ts': ["// const label = '$' + amount;", 'const label = formatPrice(amount);'].join(
        '\n',
      ),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should return score 100 for clean code', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': [
        'const total = items.reduce((sum, item) => sum + item.price, 0);',
        'const names = items.map((item) => item.name);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag toFixed() inside a template literal without a money identifier', async () => {
    const context = mockContext(['src/stats.ts'], {
      'src/stats.ts': [
        // eslint-disable-next-line no-template-curly-in-string
        'const label = `${ratio.toFixed(2)}x`;',
        // eslint-disable-next-line no-template-curly-in-string
        'const duration = `${latency.toFixed(1)}ms`;',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag identifiers that merely start with a money word', async () => {
    const context = mockContext(['src/survey.ts'], {
      'src/survey.ts': 'const score = feedbackRating.toFixed(1);',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should flag toFixed() on a camelCase money identifier', async () => {
    const context = mockContext(['src/cart.ts'], {
      'src/cart.ts': 'const label = displayPrice.toFixed(2);',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('toFixed');
  });

  it('should flag toFixed() on snake_case money identifiers', async () => {
    const context = mockContext(['src/invoice.ts'], {
      'src/invoice.ts': [
        'const subtotal = total_cost.toFixed(2);',
        'const shipping = shipping_fee.toFixed(2);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]?.message).toContain('toFixed');
    expect(result.issues[1]?.message).toContain('toFixed');
  });

  it('should not flag repeated identical date-part getters in comparisons', async () => {
    const context = mockContext(['src/date.ts'], {
      'src/date.ts': 'if (date.getDay() === 0 || date.getDay() === 6) {',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag date-part getters in a numeric expression', async () => {
    const context = mockContext(['src/duration.ts'], {
      'src/duration.ts': 'const minutesSinceMidnight = date.getHours() * 60 + date.getMinutes();',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag format() calls whose argument merely contains MM or DD', async () => {
    const context = mockContext(['src/logger.ts'], {
      'src/logger.ts': [
        "logger.format(message, 'SUMMARY');",
        "const text = widget.format('COMMENT_TEMPLATE');",
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag a dollar sign used as a regex anchor', async () => {
    const context = mockContext(['src/matcher.ts'], {
      'src/matcher.ts': "const anchored = new RegExp(prefix + '$');",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should flag currency concatenation even when the line uses toLocaleString', async () => {
    const context = mockContext(['src/price.ts'], {
      'src/price.ts': "const label = '$' + totalAmount.toLocaleString();",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Currency symbol');
  });

  it('should analyze only added lines with real file line numbers in PR mode', async () => {
    const diff = [
      'diff --git a/src/price.ts b/src/price.ts',
      'index 0000000..1111111 100644',
      '--- a/src/price.ts',
      '+++ b/src/price.ts',
      '@@ -10,4 +10,5 @@ export function renderPrice(): string {',
      '   const amount = getAmount();',
      '-  const label = formatPrice(amount);',
      "+  const label = '$' + amount;",
      "+  // const oldLabel = '$' + amount;",
      '   return label;',
    ].join('\n');
    const context = mockPullRequestContext(['src/price.ts'], { 'src/price.ts': diff });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.line).toBe(11);
    expect(result.issues[0]?.filePath).toBe('src/price.ts');
  });

  it('should not flag removed lines or plain dollar strings in PR mode', async () => {
    const diff = [
      'diff --git a/src/deals.ts b/src/deals.ts',
      '--- a/src/deals.ts',
      '+++ b/src/deals.ts',
      '@@ -1,3 +1,3 @@',
      "-const label = '$' + amount;",
      '+const label = formatPrice(amount);',
      "+const deal = '$99 deal';",
    ].join('\n');
    const context = mockPullRequestContext(['src/deals.ts'], { 'src/deals.ts': diff });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('should report file path and line number on issues', async () => {
    const context = mockContext(['src/cart.ts'], {
      'src/cart.ts': ['const items = getItems();', 'const label = totalCost.toFixed(2);'].join(
        '\n',
      ),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.filePath).toBe('src/cart.ts');
    expect(result.issues[0]?.line).toBe(2);
  });
});
