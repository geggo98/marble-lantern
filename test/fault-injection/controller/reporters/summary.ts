// A reporter that prints, after the run, every test with its outcome and the reason of every expected failure and every skip.
// Why: the list reporter shows a skipped test as a dash without the reason, and an expected failure as a pass. In this suite neither may pass unseen.
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { mkdirSync, writeFileSync } from 'node:fs';

export default class Summary implements Reporter {
  private rows: { status: string; title: string; note: string }[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    const ann = (type: string): string => test.annotations.filter((a) => a.type === type).map((a) => a.description ?? '').join(' ');
    let status: string;
    let note = '';
    if (result.status === 'skipped') {
      status = 'SKIPPED';
      note = ann('skip') || ann('fixme') || 'no reason annotation: Playwright skips the rest of a serial group after a failure';
    } else if (test.expectedStatus === 'failed' && result.status === 'failed') {
      status = 'EXPECTED-FAIL';
      note = ann('fail') || 'no reason given';
    } else if (test.expectedStatus === 'failed' && result.status === 'passed') {
      status = 'UNEXPECTED-PASS';
      note = `listed as expected to fail (${ann('fail')}); it passed, so remove it from expected-failures.json`;
    } else if (result.status === 'passed') {
      status = 'PASSED';
    } else {
      status = `FAILED (${result.status})`;
      note = (result.error?.message ?? '').split('\n')[0]!.slice(0, 200);
    }
    this.rows.push({ status, title: test.titlePath().slice(2).join(' > '), note });
  }

  onEnd(result: FullResult): void {
    const counts = new Map<string, number>();
    for (const r of this.rows) counts.set(r.status.split(' ')[0]!, (counts.get(r.status.split(' ')[0]!) ?? 0) + 1);
    const lines = ['', '---- fault-injection summary ----', ...this.rows.map((r) => `${r.status.padEnd(16)} ${r.title}${r.note ? `\n${' '.repeat(17)}${r.note}` : ''}`), '', `run: ${result.status}; ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ')}`, ''];
    const text = lines.join('\n');
    console.log(text);
    try {
      const dir = `/results/${process.env.FI_RUN_ID ?? 'local'}`;
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/summary.txt`, text);
    } catch {
      // the console output stands
    }
  }
}
