import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient } from '@angular/common/http';
import { interval } from 'rxjs';

@Component({
  selector: 'app-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p>{{ title() }}: {{ average() }}</p>
    <span *ngFor="let value of values(); trackBy: trackValue">{{ value }}</span>
    @for (value of values(); track value) {
      <em>{{ value }}</em>
    }
  `,
})
export class StatsComponent {
  private readonly http = inject(HttpClient);
  public readonly title = signal('Stats');
  public readonly values = signal<Array<number>>([]);
  public readonly average = computed(() => this.values().reduce((sum, value) => sum + value, 0));

  public constructor() {
    interval(1000)
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((value) => this.values.update((values) => [...values, value]));
    this.http.get<Array<number>>('/api/stats').subscribe((values) => this.values.set(values));
  }

  public trackValue(index: number): number {
    return index;
  }
}
