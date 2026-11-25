import moment from 'moment';

import { formatLegacy } from './legacy/format';

export function receipt(total: number): string {
  return `${moment().format()} ${formatLegacy(total)}`;
}
