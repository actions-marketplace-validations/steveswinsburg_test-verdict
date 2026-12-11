import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseGlobList } from '../../src/core/config-loader.js';
import { runVerdict } from '../../src/core/runner.js';

const fixturesDir = path.resolve(process.cwd(), 'tests/fixtures');
const tempDirs: string[] = [];

function makeWorkspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-verdict-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('config loader and runner end-to-end', () => {
  it('evaluates named monorepo groups from .test-verdict.yml and applies exclusions', async () => {
    const ws = makeWorkspace();
    cpSync(path.join(fixturesDir, 'sample.lcov.info'), path.join(ws, 'web.lcov.info'));
    cpSync(path.join(fixturesDir, 'sample.jacoco.xml'), path.join(ws, 'jacoco.xml'));

    writeFileSync(
      path.join(ws, '.test-verdict.yml'),
      `
title: Polyglot Monorepo
exclude:
  - "**/strings.ts"
groups:
  - name: frontend
    files:
      - "web.lcov.info"
    thresholds:
      min-line: 75
  - name: backend
    files:
      - "jacoco.xml"
    thresholds:
      min-line: 60
`,
    );

    const result = await runVerdict({
      workingDirectory: ws,
      repoFiles: ['src/math.ts', 'src/strings.ts', 'services/api/src/main/java/com/acme/service/OrderService.java'],
      changedLines: new Map([['src/math.ts', new Set([5, 6, 7])]]),
    });

    expect(result.title).toBe('Polyglot Monorepo');
    expect(result.passed).toBe(true);
    expect(result.groups).toHaveLength(2);
    expect(result.groups[0]?.summary.lines).toEqual({ covered: 4, total: 5, pct: 80 });
    expect(result.overall.files.has('src/strings.ts')).toBe(false);
    expect(result.overall.files.has('services/api/src/main/java/com/acme/service/OrderService.java')).toBe(true);
    expect(result.overall.diffCoverage?.pct).toBe(66.67);
  });

  it('fails when failOnEmpty=true and enforce=true, and warns when failOnEmpty=false', async () => {
    const ws = makeWorkspace();

    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['**/does-not-exist.xml'],
        enforce: true,
        failOnEmpty: true,
      }),
    ).rejects.toThrow(/No coverage report files matched/);

    const warned = await runVerdict({
      workingDirectory: ws,
      files: ['**/does-not-exist.xml'],
      enforce: true,
      failOnEmpty: false,
    });
    expect(warned.passed).toBe(true);
    expect(warned.warnings.some((w) => w.code === 'EMPTY_REPORTS')).toBe(true);
  });

  it('fails when matched reports contain 0 measured files, 0 coverable lines, or all files are excluded', async () => {
    const ws = makeWorkspace();

    // 1. 0-byte lcov report (auto and explicit format)
    writeFileSync(path.join(ws, 'empty.lcov.info'), '');
    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['empty.lcov.info'],
        thresholds: { minLine: 80 },
      }),
    ).rejects.toThrow(/contained 0 measured source files/);
    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['empty.lcov.info'],
        format: 'lcov',
        thresholds: { minLine: 80 },
      }),
    ).rejects.toThrow(/contained 0 measured source files/);

    // 2. LCOV with TN/end_of_record and no SF records
    writeFileSync(path.join(ws, 'no-sf.lcov.info'), 'TN:\nend_of_record\n');
    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['no-sf.lcov.info'],
        format: 'lcov',
        thresholds: { minLine: 80 },
      }),
    ).rejects.toThrow(/contained 0 measured source files/);

    // 3. Valid report where exclude filters out every file
    cpSync(path.join(fixturesDir, 'sample.lcov.info'), path.join(ws, 'valid.lcov.info'));
    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['valid.lcov.info'],
        exclude: ['**'],
        thresholds: { minLine: 80 },
      }),
    ).rejects.toThrow(/were filtered out by include\/exclude patterns/);

    // 4. Report with SF record but 0 DA/branch/function records
    writeFileSync(path.join(ws, 'zero-lines.lcov.info'), 'SF:src/empty.ts\nend_of_record\n');
    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['zero-lines.lcov.info'],
        thresholds: { minLine: 80 },
      }),
    ).rejects.toThrow(/contained 0 coverable lines or metrics/);

    // Degrades cleanly to EMPTY_REPORTS warning when failOnEmpty=false or enforce=false
    const warnedNoFail = await runVerdict({
      workingDirectory: ws,
      files: ['no-sf.lcov.info'],
      format: 'lcov',
      thresholds: { minLine: 80 },
      failOnEmpty: false,
    });
    expect(warnedNoFail.passed).toBe(true);
    expect(warnedNoFail.warnings.some((w) => w.code === 'EMPTY_REPORTS')).toBe(true);

    const warnedNoEnforce = await runVerdict({
      workingDirectory: ws,
      files: ['empty.lcov.info'],
      thresholds: { minLine: 80 },
      enforce: false,
      failOnEmpty: true,
    });
    expect(warnedNoEnforce.passed).toBe(true);
    expect(warnedNoEnforce.warnings.some((w) => w.code === 'EMPTY_REPORTS')).toBe(true);
  });

  it('supports disabling config via false/none and prevents implicit config from weakening caller gates', async () => {
    const ws = makeWorkspace();
    cpSync(path.join(fixturesDir, 'sample.lcov.info'), path.join(ws, 'coverage.lcov.info'));
    writeFileSync(
      path.join(ws, 'dummy.lcov.info'),
      'SF:src/dummy.ts\nDA:1,1\nend_of_record\n',
    );
    writeFileSync(
      path.join(ws, '.test-verdict.yml'),
      `
exclude:
  - "**"
groups:
  - name: weakened
    files:
      - "dummy.lcov.info"
    thresholds:
      min-line: 10
`,
    );

    // Disabling config via false, "none", or "false" ignores .test-verdict.yml completely
    for (const disabledVal of [false, 'none', 'false'] as const) {
      const res = await runVerdict({
        workingDirectory: ws,
        configPath: disabledVal,
        files: ['coverage.lcov.info'],
        repoFiles: ['src/math.ts', 'src/strings.ts'],
        thresholds: { minLine: 70 },
      });
      expect(res.passed).toBe(true);
      expect(res.groups).toHaveLength(0);
      expect(res.overall.files.size).toBe(2);
    }

    // Implicit .test-verdict.yml groups do NOT hijack explicit caller `files`
    const implicitWithFiles = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      repoFiles: ['src/math.ts', 'src/strings.ts'],
      exclude: ['**/strings.ts'],
      thresholds: { minLine: 75 },
    });
    expect(implicitWithFiles.groups).toHaveLength(0);
    expect(implicitWithFiles.overall.matchedFiles).toEqual(['coverage.lcov.info']);

    // Explicit config file runs groups, but caller thresholds act as a strict floor
    writeFileSync(
      path.join(ws, 'custom.yml'),
      `
groups:
  - name: weakened
    files:
      - "coverage.lcov.info"
    thresholds:
      min-line: 10
  - name: raised
    files:
      - "dummy.lcov.info"
    thresholds:
      min-line: 95
`,
    );
    const explicitConfig = await runVerdict({
      workingDirectory: ws,
      configPath: 'custom.yml',
      repoFiles: ['src/math.ts', 'src/strings.ts', 'src/dummy.ts'],
      thresholds: { minLine: 90 },
      enforce: false,
    });
    expect(explicitConfig.groups).toHaveLength(2);
    // "weakened" tried to set min-line: 10, but caller floor 90 still fails (sample.lcov.info is 75%)
    expect(explicitConfig.groups[0]?.passed).toBe(false);
    expect(explicitConfig.groups[0]?.violations[0]?.expected).toBe(90);
    // "raised" kept its stricter 95% threshold (dummy.lcov.info is 100%)
    expect(explicitConfig.groups[1]?.passed).toBe(true);
  });

  it('fails closed on diffFetchError when diff thresholds are enforced, and warns otherwise', async () => {
    const ws = makeWorkspace();
    cpSync(path.join(fixturesDir, 'sample.lcov.info'), path.join(ws, 'coverage.lcov.info'));

    await expect(
      runVerdict({
        workingDirectory: ws,
        files: ['coverage.lcov.info'],
        repoFiles: ['src/math.ts', 'src/strings.ts'],
        thresholds: { minDiffLine: 90 },
        enforce: true,
        diffFetchError: 'GitHub API 500 error',
      }),
    ).rejects.toThrow(/GitHub API 500 error/);

    const warnedNoEnforce = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      repoFiles: ['src/math.ts', 'src/strings.ts'],
      thresholds: { minDiffLine: 90 },
      enforce: false,
      diffFetchError: 'GitHub API 500 error',
    });
    expect(warnedNoEnforce.passed).toBe(true);
    expect(warnedNoEnforce.warnings.some((w) => w.code === 'DIFF_UNAVAILABLE')).toBe(true);

    const warnedNoDiffThreshold = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      repoFiles: ['src/math.ts', 'src/strings.ts'],
      thresholds: { minLine: 50 },
      enforce: true,
      diffFetchError: 'GitHub API 500 error',
    });
    expect(warnedNoDiffThreshold.passed).toBe(true);
    expect(warnedNoDiffThreshold.warnings.some((w) => w.code === 'DIFF_UNAVAILABLE')).toBe(true);
  });

  it('counts unmeasured changed source files matching include globs as 0% diff coverage', async () => {
    const ws = makeWorkspace();
    cpSync(path.join(fixturesDir, 'sample.lcov.info'), path.join(ws, 'coverage.lcov.info'));

    const res = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      include: ['src/**/*.ts'],
      exclude: ['**/*.test.ts'],
      repoFiles: ['src/math.ts', 'src/strings.ts', 'src/untested.ts', 'src/untested.test.ts', 'README.md'],
      changedLines: new Map([
        ['src/math.ts', new Set([5])],
        ['src/untested.ts', new Set([1, 2, 3, 4])],
        ['src/untested.test.ts', new Set([1, 2])],
        ['README.md', new Set([10])],
      ]),
      thresholds: { minDiffLine: 80 },
      enforce: false,
    });

    expect(res.passed).toBe(false);
    expect(res.overall.diffCoverage?.coverableLines).toBe(5);
    expect(res.overall.diffCoverage?.coveredLines).toBe(1);
    expect(res.overall.diffCoverage?.pct).toBe(20);
    const unmeasured = res.overall.diffCoverage?.files.find((f) => f.path === 'src/untested.ts');
    expect(unmeasured?.unmeasured).toBe(true);
    expect(unmeasured?.pct).toBe(0);
    expect(unmeasured?.uncoveredLines).toEqual([1, 2, 3, 4]);
    expect(res.overall.diffCoverage?.files.some((f) => f.path === 'README.md')).toBe(false);
    expect(res.overall.diffCoverage?.files.some((f) => f.path === 'src/untested.test.ts')).toBe(false);
  });

  it('warns with SUSPICIOUS_SINGLE_LINE_COVERAGE when multi-line disk files report 1/1 covered', async () => {
    const ws = makeWorkspace();
    mkdirSync(path.join(ws, 'src'), { recursive: true });
    const longFile = Array.from({ length: 30 }, (_, idx) => `export const line${idx} = ${idx};`).join('\n');

    const suspiciousFiles = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    for (const relPath of suspiciousFiles) {
      writeFileSync(path.join(ws, relPath), longFile);
    }
    writeFileSync(path.join(ws, 'src/real.ts'), longFile);

    writeFileSync(
      path.join(ws, 'coverage.lcov.info'),
      [
        'SF:src/a.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/b.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/c.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/real.ts',
        'DA:1,1',
        'DA:2,1',
        'DA:3,0',
        'end_of_record',
      ].join('\n'),
    );

    const res = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      repoFiles: [...suspiciousFiles, 'src/real.ts'],
      thresholds: { minLine: 50 },
    });

    expect(res.passed).toBe(true);
    const warning = res.warnings.find((w) => w.code === 'SUSPICIOUS_SINGLE_LINE_COVERAGE');
    expect(warning).toBeDefined();
    expect(warning?.message).toContain('3 of 4 measured files');
    expect(warning?.message).toContain('src/a.ts, src/b.ts, src/c.ts');
  });

  it('does not warn on short 1/1 files, files with branches or functions, or missing disk files', async () => {
    const ws = makeWorkspace();
    mkdirSync(path.join(ws, 'src'), { recursive: true });
    const shortFile = 'export * from "./impl";\n';
    const longFile = Array.from({ length: 30 }, (_, idx) => `export const line${idx} = ${idx};`).join('\n');

    writeFileSync(path.join(ws, 'src/barrel1.ts'), shortFile);
    writeFileSync(path.join(ws, 'src/barrel2.ts'), shortFile);
    writeFileSync(path.join(ws, 'src/barrel3.ts'), shortFile);
    writeFileSync(path.join(ws, 'src/with-branch.ts'), longFile);
    writeFileSync(path.join(ws, 'src/with-fn.ts'), longFile);
    // src/not-checked-out.ts intentionally omitted from disk

    writeFileSync(
      path.join(ws, 'coverage.lcov.info'),
      [
        'SF:src/barrel1.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/barrel2.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/barrel3.ts',
        'DA:1,1',
        'end_of_record',
        'SF:src/with-branch.ts',
        'DA:1,1',
        'BRDA:1,0,0,1',
        'end_of_record',
        'SF:src/with-fn.ts',
        'FN:1,fn',
        'FNDA:1,fn',
        'DA:1,1',
        'end_of_record',
        'SF:src/not-checked-out.ts',
        'DA:1,1',
        'end_of_record',
      ].join('\n'),
    );

    const res = await runVerdict({
      workingDirectory: ws,
      files: ['coverage.lcov.info'],
      repoFiles: [
        'src/barrel1.ts',
        'src/barrel2.ts',
        'src/barrel3.ts',
        'src/with-branch.ts',
        'src/with-fn.ts',
        'src/not-checked-out.ts',
      ],
    });

    expect(res.passed).toBe(true);
    expect(res.warnings.some((w) => w.code === 'SUSPICIOUS_SINGLE_LINE_COVERAGE')).toBe(false);
  });

  it('respects 10% ratio gate, truncates sample list past 3 files, and blocks symlink escapes', async () => {
    const ws = makeWorkspace();
    const outsideDir = makeWorkspace();
    mkdirSync(path.join(ws, 'src'), { recursive: true });
    const longFile = Array.from({ length: 30 }, (_, idx) => `export const line${idx} = ${idx};`).join('\n');

    // 1. Below 10% ratio (3 suspicious out of 33 measured files) and below 10 absolute -> no warning
    const lowRatioRecords: string[] = [];
    const lowRatioRepoFiles: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const p = `src/sus-${i}.ts`;
      writeFileSync(path.join(ws, p), longFile);
      lowRatioRepoFiles.push(p);
      lowRatioRecords.push(`SF:${p}\nDA:1,1\nend_of_record`);
    }
    for (let i = 0; i < 30; i += 1) {
      const p = `src/normal-${i}.ts`;
      writeFileSync(path.join(ws, p), longFile);
      lowRatioRepoFiles.push(p);
      lowRatioRecords.push(`SF:${p}\nDA:1,1\nDA:2,1\nend_of_record`);
    }
    writeFileSync(path.join(ws, 'low-ratio.lcov.info'), lowRatioRecords.join('\n'));

    const lowRatioRes = await runVerdict({
      workingDirectory: ws,
      files: ['low-ratio.lcov.info'],
      repoFiles: lowRatioRepoFiles,
    });
    expect(lowRatioRes.warnings.some((w) => w.code === 'SUSPICIOUS_SINGLE_LINE_COVERAGE')).toBe(false);

    // 2. Above 3 suspicious files triggers ", and N more" and ignores symlink escaping outside ws
    writeFileSync(path.join(ws, 'src/sus-3.ts'), longFile);
    writeFileSync(path.join(outsideDir, 'secret.ts'), longFile);
    symlinkSync(path.join(outsideDir, 'secret.ts'), path.join(ws, 'src/escaped.ts'));

    writeFileSync(
      path.join(ws, 'four-sus.lcov.info'),
      [
        'SF:src/sus-0.ts\nDA:1,1\nend_of_record',
        'SF:src/sus-1.ts\nDA:1,1\nend_of_record',
        'SF:src/sus-2.ts\nDA:1,1\nend_of_record',
        'SF:src/sus-3.ts\nDA:1,1\nend_of_record',
        'SF:src/escaped.ts\nDA:1,1\nend_of_record',
      ].join('\n'),
    );

    const fourRes = await runVerdict({
      workingDirectory: ws,
      files: ['four-sus.lcov.info'],
      repoFiles: ['src/sus-0.ts', 'src/sus-1.ts', 'src/sus-2.ts', 'src/sus-3.ts', 'src/escaped.ts'],
    });
    const warning = fourRes.warnings.find((w) => w.code === 'SUSPICIOUS_SINGLE_LINE_COVERAGE');
    expect(warning).toBeDefined();
    expect(warning?.message).toContain('4 of 5 measured files');
    expect(warning?.message).toContain('src/sus-0.ts, src/sus-1.ts, src/sus-2.ts, and 1 more');
    expect(warning?.message).not.toContain('escaped.ts');
  });

  it('preserves commas inside brace globs across parseGlobList and YAML config strings', async () => {
    expect(parseGlobList('src/**/*.{ts,tsx}')).toEqual(['src/**/*.{ts,tsx}']);
    expect(parseGlobList('src/**/*.{ts,tsx}, lib/**/*.{js,mjs}')).toEqual([
      'src/**/*.{ts,tsx}',
      'lib/**/*.{js,mjs}',
    ]);
    expect(parseGlobList('{src,packages/{a,b}}/**/*.{ts,tsx}')).toEqual([
      '{src,packages/{a,b}}/**/*.{ts,tsx}',
    ]);
    expect(parseGlobList('src/**/*.{ts,tsx}\r\n\r\n  lib/**/*.js  \n')).toEqual([
      'src/**/*.{ts,tsx}',
      'lib/**/*.js',
    ]);
    // Unclosed brace resets on newline so it cannot swallow subsequent patterns
    expect(parseGlobList('src/{a,b\nlib/**/*.ts, dist/**')).toEqual([
      'src/{a,b',
      'lib/**/*.ts',
      'dist/**',
    ]);

    const ws = makeWorkspace();
    writeFileSync(
      path.join(ws, 'brace.lcov.info'),
      [
        'SF:src/button.tsx\nDA:1,1\nend_of_record',
        'SF:src/math.ts\nDA:1,1\nend_of_record',
        'SF:src/button.test.tsx\nDA:1,0\nend_of_record',
        'SF:src/math.spec.ts\nDA:1,0\nend_of_record',
      ].join('\n'),
    );
    writeFileSync(
      path.join(ws, '.test-verdict.yml'),
      [
        'files: "brace.lcov.info"',
        'include: "src/**/*.{ts,tsx}"',
        'exclude: "src/**/*.{test,spec}.{ts,tsx}"',
      ].join('\n'),
    );

    const res = await runVerdict({
      workingDirectory: ws,
      repoFiles: ['src/button.tsx', 'src/math.ts', 'src/button.test.tsx', 'src/math.spec.ts'],
    });
    expect(res.overall.files.has('src/button.tsx')).toBe(true);
    expect(res.overall.files.has('src/math.ts')).toBe(true);
    expect(res.overall.files.has('src/button.test.tsx')).toBe(false);
    expect(res.overall.files.has('src/math.spec.ts')).toBe(false);
  });
});
