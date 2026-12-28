import { describe, expect, it } from 'vitest';

import { analyzeAngularFile, templatePathsOf } from './angularPatternRules';
import { AngularPatternsAspect } from './AngularPatternsAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult } from '../../types';

const aspect = new AngularPatternsAspect();

const angularPackageJson = JSON.stringify({ dependencies: { '@angular/core': '^19.0.0' } });

function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return aspect.run(
    createFakeAuditContext({
      fileContents: { 'package.json': angularPackageJson, ...fileContents },
    }),
  );
}

function messagesOf(
  content: string,
  templates: ReadonlyMap<string, string> = new Map(),
): ReadonlyArray<string> {
  return analyzeAngularFile('src/app/widget.component.ts', content, templates).map(
    (finding) => finding.message,
  );
}

const leakyComponent = `import { Component, OnInit } from '@angular/core';
import { interval } from 'rxjs';

@Component({
  selector: 'app-clock',
  template: \`
    <p>{{ formatTime() }}</p>
    <li *ngFor="let tick of ticks">{{ tick }}</li>
  \`,
})
export class ClockComponent implements OnInit {
  public ticks: Array<number> = [];
  public ngOnInit(): void {
    interval(1000).subscribe((tick) => this.ticks.push(tick));
  }
  public formatTime(): string {
    return new Date().toISOString();
  }
}
`;

const cleanComponent = `import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient } from '@angular/common/http';
import { interval, Subscription } from 'rxjs';

@Component({
  selector: 'app-clock',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: \`
    <p>{{ label() }} {{ total() }}</p>
    <button (click)="reset()">Reset</button>
    <li *ngFor="let tick of ticks; trackBy: trackTick">{{ tick | number: format('x') }}</li>
    @for (tick of ticks; track tick) { <span>{{ tick }}</span> }
  \`,
})
export class ClockComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly subscription = new Subscription();
  public ticks: Array<number> = [];
  public readonly label = signal('Ticks');
  public readonly total = computed(() => this.ticks.length);
  public format = (value: string): string => value;
  public ngOnInit(): void {
    interval(1000).pipe(takeUntilDestroyed(this.destroyRef)).subscribe((tick) => this.ticks.push(tick));
    this.http.get('/api/ticks').subscribe();
    this.subscription.add(interval(500).subscribe());
    const kept = interval(250).subscribe();
    kept.unsubscribe();
  }
  public reset(): void {
    this.ticks = [];
  }
  public trackTick(index: number): number {
    return index;
  }
}
`;

describe('AngularPatternsAspect', () => {
  it('skips projects that do not depend on @angular/core', async () => {
    const result = await aspect.run(
      createFakeAuditContext({ fileContents: { 'package.json': '{}', 'a.component.ts': '' } }),
    );
    expect(result.summary).toBe('Not an Angular project; skipped.');
    expect(result.issues).toEqual([]);
  });

  it('flags an unmanaged subscription, a template method call and *ngFor without trackBy', async () => {
    const result = await run({ 'src/app/clock.component.ts': leakyComponent });
    expect(
      result.issues.map(({ filePath, line, severity, message }) => ({
        filePath,
        line,
        severity,
        message,
      })),
    ).toEqual([
      {
        filePath: 'src/app/clock.component.ts',
        line: 14,
        severity: 'medium',
        message: 'subscribe() in ClockComponent is never unsubscribed, so it outlives the view',
      },
      {
        filePath: 'src/app/clock.component.ts',
        line: 7,
        severity: 'low',
        message:
          'Template calls method formatTime() in a binding, which re-runs on every change detection cycle',
      },
      {
        filePath: 'src/app/clock.component.ts',
        line: 8,
        severity: 'low',
        message: '*ngFor without trackBy re-creates every item when the list changes',
      },
    ]);
    expect(result.score).toBeLessThan(100);
  });

  it('accepts the idiomatic forms: takeUntilDestroyed, HttpClient, kept subscriptions, signals, events and trackBy', async () => {
    const result = await run({ 'src/app/clock.component.ts': cleanComponent });
    expect(result.issues).toEqual([]);
    expect(result.summary).toBe('No Angular pattern issues found.');
  });

  it('reports template findings on the external template file', async () => {
    const component = `import { Component } from '@angular/core';
@Component({ selector: 'app-list', templateUrl: './list.component.html' })
export class ListComponent {
  public items: Array<string> = [];
  public describe(item: string): string { return item; }
}
`;
    const template = '<ul>\n  <li *ngFor="let item of items">{{ describe(item) }}</li>\n</ul>\n';
    const result = await run({
      'src/app/list/list.component.ts': component,
      'src/app/list/list.component.html': template,
    });
    expect(result.issues.map(({ filePath, line }) => ({ filePath, line }))).toEqual([
      { filePath: 'src/app/list/list.component.html', line: 2 },
      { filePath: 'src/app/list/list.component.html', line: 2 },
    ]);
  });

  it('flags a large component that keeps the default change detection strategy', () => {
    const rows = Array.from({ length: 120 }, (_, index) => `<p>row ${index.toString()}</p>`);
    const component = (
      options: string,
    ): string => `import { ChangeDetectionStrategy, Component } from '@angular/core';
@Component({ selector: 'app-big', ${options} templateUrl: './big.html' })
export class BigComponent {}
`;
    const templates = new Map([['src/app/big.html', rows.join('\n')]]);
    expect(messagesOf(component(''), templates)).toEqual([
      'Large component BigComponent uses the default change detection strategy',
    ]);
    expect(
      messagesOf(component('changeDetection: ChangeDetectionStrategy.OnPush,'), templates),
    ).toEqual([]);
    // A small component on the default strategy is not worth flagging.
    expect(messagesOf(component(''), new Map([['src/app/big.html', '<p>small</p>']]))).toEqual([]);
  });

  it('checks directives for subscriptions but ignores services', () => {
    const directive = `import { Directive } from '@angular/core';
import { fromEvent } from 'rxjs';
@Directive({ selector: '[appTrack]' })
export class TrackDirective {
  public constructor() { fromEvent(document, 'click').subscribe(); }
}
`;
    expect(messagesOf(directive)).toEqual([
      'subscribe() in TrackDirective is never unsubscribed, so it outlives the view',
    ]);
    const service = directive.replace("@Directive({ selector: '[appTrack]' })", '@Injectable()');
    expect(messagesOf(service)).toEqual([]);
  });

  it('treats take, first and takeUntil as ending the subscription', () => {
    for (const operator of ['take(1)', 'first()', 'takeUntil(this.destroyed)']) {
      const component = `import { Component } from '@angular/core';
@Component({ selector: 'app-a', template: '' })
export class AComponent {
  public constructor() { source.pipe(${operator}).subscribe(); }
}
`;
      expect(messagesOf(component), operator).toEqual([]);
    }
  });

  it('only counts component methods called in bindings, not in strings or property calls', () => {
    const component = String.raw`import { Component } from '@angular/core';
@Component({
  selector: 'app-a',
  template: '<a [title]="\'label()\'" [href]="link.build()" [class.active]="isActive()">x</a>',
})
export class AComponent {
  public link = { build: (): string => '' };
  public label(): string { return ''; }
  public build(): string { return ''; }
  public isActive(): boolean { return true; }
}
`;
    expect(messagesOf(component)).toEqual([
      'Template calls method isActive() in a binding, which re-runs on every change detection cycle',
    ]);
  });

  it('reads method calls from control flow blocks with nested parentheses', () => {
    const component = `import { Component } from '@angular/core';
@Component({
  selector: 'app-a',
  template: \`@if (visible(items().length)) { <p>shown</p> }\`,
})
export class AComponent {
  public items(): Array<string> { return []; }
  public visible(count: number): boolean { return count > 0; }
}
`;
    expect(messagesOf(component)).toEqual([
      'Template calls method visible() in a binding, which re-runs on every change detection cycle',
      'Template calls method items() in a binding, which re-runs on every change detection cycle',
    ]);
  });

  it('lists the external templates of a file', () => {
    expect(
      templatePathsOf(
        'src/app/list/list.component.ts',
        "@Component({ templateUrl: '../shared/list.html' })\nexport class ListComponent {}\n",
      ),
    ).toEqual(['src/app/shared/list.html']);
  });

  it('in PR mode, reviews the component of a changed template', async () => {
    const component = `import { Component } from '@angular/core';
@Component({ selector: 'app-list', templateUrl: './list.component.html' })
export class ListComponent { public items: Array<string> = []; }
`;
    const template = '<li *ngFor="let item of items">{{ item }}</li>\n';
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': angularPackageJson,
          'src/list.component.ts': component,
          'src/list.component.html': template,
          'src/other.component.ts': leakyComponent,
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/list.component.html']),
        },
      }),
    );
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['src/list.component.html']);
  });

  it('leaves spec files out of the scan', async () => {
    const result = await run({ 'src/app/clock.component.spec.ts': leakyComponent });
    expect(result.issues).toEqual([]);
  });
});

describe('AngularPatternsAspect review follow-ups', () => {
  const componentWith = (template: string, members: string): string =>
    `import { Component } from '@angular/core';
@Component({ selector: 'app-a', template: ${JSON.stringify(template)} })
export class AComponent {
${members}
}
`;
  const subscribing = (body: string, members = ''): string =>
    `import { Component, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
@Component({ selector: 'app-a', template: '' })
export class AComponent {
${members}
  public constructor() { ${body} }
}
`;
  const leakMessage = 'subscribe() in AComponent is never unsubscribed, so it outlives the view';

  it('in PR mode, maps a changed template to the component whose templateUrl points to it', async () => {
    const component = `import { Component } from '@angular/core';
@Component({ selector: 'app-list', templateUrl: '../shared/list.html' })
export class ListComponent { public items: Array<string> = []; }
`;
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': angularPackageJson,
          'src/app/list/list.component.ts': component,
          'src/app/shared/list.html': '<li *ngFor="let item of items">{{ item }}</li>\n',
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/app/shared/list.html']),
        },
      }),
    );
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['src/app/shared/list.html']);
  });

  it('only counts completing operators that govern the subscribed stream, in order', () => {
    expect(
      messagesOf(
        subscribing('interval(1000).pipe(switchMap(() => of(1).pipe(take(1)))).subscribe();'),
      ),
    ).toEqual([leakMessage]);
    expect(
      messagesOf(
        subscribing('interval(1000).pipe(take(1), switchMap(() => interval(10))).subscribe();'),
      ),
    ).toEqual([leakMessage]);
    expect(
      messagesOf(
        subscribing('interval(1000).pipe(switchMap(() => interval(10)), take(1)).subscribe();'),
      ),
    ).toEqual([]);
    expect(
      messagesOf(
        subscribing('interval(1000).pipe(map((x) => x)).pipe(takeUntilDestroyed()).subscribe();'),
      ),
    ).toEqual([]);
  });

  it('recognizes HttpClient and ActivatedRoute by their injection, not by variable names', () => {
    expect(
      messagesOf(subscribing('interval(1000).pipe(map((route) => route + 1)).subscribe();')),
    ).toEqual([leakMessage]);
    expect(
      messagesOf(
        subscribing(
          "this.api.get('/x').subscribe();",
          '  private readonly api = inject(HttpClient);',
        ),
      ),
    ).toEqual([]);
    expect(
      messagesOf(
        subscribing(
          'this.params.paramMap.subscribe();',
          '  private readonly params: ActivatedRoute = inject(ActivatedRoute);',
        ),
      ),
    ).toEqual([]);
    expect(
      messagesOf(
        subscribing("this.http.get('/x').subscribe();", '  private readonly http = inject(Store);'),
      ),
    ).toEqual([leakMessage]);
  });

  it('ignores calls inside string literals with escaped quotes', () => {
    const component = componentWith(
      String.raw`<p>{{ 'don\'t formatTime()' }}</p>`,
      '  public formatTime(): string { return ""; }',
    );
    expect(messagesOf(component)).toEqual([]);
  });

  it('skips parentheses inside strings when reading a control flow condition', () => {
    const component = componentWith(
      "@if (label === ')' && visible()) { <p>x</p> }",
      '  public label = "";\n  public visible(): boolean { return true; }',
    );
    expect(messagesOf(component)).toEqual([
      'Template calls method visible() in a binding, which re-runs on every change detection cycle',
    ]);
  });

  it('counts method calls through an explicit this', () => {
    const component = componentWith(
      '<p>{{ this.formatTime() }} {{ other.formatTime() }}</p>',
      '  public other = { formatTime: (): string => "" };\n  public formatTime(): string { return ""; }',
    );
    expect(messagesOf(component)).toEqual([
      'Template calls method formatTime() in a binding, which re-runs on every change detection cycle',
    ]);
  });

  it('ignores markup inside HTML comments and keeps later lines accurate', () => {
    const template =
      '<!--\n  <li *ngFor="let item of items">{{ formatTime() }}</li>\n-->\n<li *ngFor="let item of items">{{ item }}</li>\n';
    const findings = analyzeAngularFile(
      'src/app/list.component.ts',
      `import { Component } from '@angular/core';
@Component({ selector: 'app-list', templateUrl: './list.html' })
export class ListComponent {
  public items: Array<string> = [];
  public formatTime(): string { return ''; }
}
`,
      new Map([['src/app/list.html', template]]),
    );
    expect(findings.map(({ line, message }) => ({ line, message }))).toEqual([
      { line: 4, message: '*ngFor without trackBy re-creates every item when the list changes' },
    ]);
  });
  it('treats concatWith, mergeWith and combineLatestWith after take as keeping the stream alive', () => {
    for (const operator of ['concatWith', 'mergeWith', 'combineLatestWith']) {
      expect(
        messagesOf(
          subscribing(`interval(1000).pipe(take(1), ${operator}(interval(1000))).subscribe();`),
        ),
      ).toEqual([leakMessage]);
    }
  });

  it('flags a self-completing service source whose operators keep subscribing', () => {
    const members = '  private readonly http = inject(HttpClient);';
    expect(
      messagesOf(
        subscribing(
          "this.http.get('/x').pipe(switchMap(() => interval(1000))).subscribe();",
          members,
        ),
      ),
    ).toEqual([leakMessage]);
    expect(
      messagesOf(
        subscribing("this.http.get('/x').pipe(map((value) => value)).subscribe();", members),
      ),
    ).toEqual([]);
    expect(
      messagesOf(
        subscribing(
          "this.http.get('/x').pipe(switchMap(() => interval(1000)), take(1)).subscribe();",
          members,
        ),
      ),
    ).toEqual([]);
  });

  it('skips a closing brace pair inside a string when reading an interpolation', () => {
    const component = componentWith(
      "<p>{{ label === '}}' ? formatTime() : '' }}</p>",
      '  public label = "";\n  public formatTime(): string { return ""; }',
    );
    expect(messagesOf(component)).toEqual([
      'Template calls method formatTime() in a binding, which re-runs on every change detection cycle',
    ]);
  });

  it('excludes calls on other objects when whitespace follows the dot', () => {
    const component = componentWith(
      '<p>{{ other . formatTime() }} {{ other\n  .formatTime() }}</p>',
      '  public other = { formatTime: (): string => "" };\n  public formatTime(): string { return ""; }',
    );
    expect(messagesOf(component)).toEqual([]);
  });

  it('maps inline template lines through the raw literal, not its decoded escapes', () => {
    const content = String.raw`import { Component } from '@angular/core';
@Component({
  selector: 'app-a',
  template: '<p>\n{{ formatTime() }}</p>',
})
export class AComponent {
  public formatTime(): string { return ''; }
}
`;
    const multiLine = `import { Component } from '@angular/core';
@Component({
  selector: 'app-a',
  template: \`<p>
    {{ formatTime() }}</p>\`,
})
export class AComponent {
  public formatTime(): string { return ''; }
}
`;
    const linesOf = (source: string): ReadonlyArray<number | undefined> =>
      analyzeAngularFile('src/app/a.component.ts', source).map((finding) => finding.line);
    expect(linesOf(content)).toEqual([4]);
    expect(linesOf(multiLine)).toEqual([5]);
  });
});
