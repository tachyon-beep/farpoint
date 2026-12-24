import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, scores } from '../showcase/charts.ts';

test('the published result follows from the published scores', () => {
  const rows = scores(),
    e = compare(rows, 'final', 'gpt-6.2-sol', 'gpt-6-luna'),
    r = (n: number | null): string => n!.toFixed(1);
  assert.deepEqual([e.n, r(e.mean), r(e.low), r(e.high)], [48, '44.8', '33.5', '56.1']);
  const x = compare(rows, 'screen', 'gpt-6.3-astra', 'gpt-6.2-sol');
  assert.deepEqual([x.n, r(x.mean), r(x.low), r(x.high)], [24, '8.6', '-2.4', '19.7']);
});
