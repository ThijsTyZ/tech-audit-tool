import { Injectable } from '@angular/core';
import { interval } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class OrderService {
  private count = 0;

  public constructor() {
    // A root service lives as long as the app, so this subscription is not a leak.
    interval(60000).subscribe(() => (this.count += 1));
  }

  public load(): Array<{ id: string; total: number }> {
    return [{ id: String(this.count), total: 10 }];
  }
}
