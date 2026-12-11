const POPOVER_POLYFILL_URL = 'https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js';
const ACTION_TAG = 'steveswinsburg/test-verdict@v1';
const ACTION_SHA = 'steveswinsburg/test-verdict@dfecc88cdd12c226846a0bcc9261ea745bab63ae # v1.0.0';

if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  import(POPOVER_POLYFILL_URL).catch(() => {});
}

const liveStatus = document.getElementById('live-status');
function announce(message) {
  if (!liveStatus) return;
  liveStatus.textContent = '';
  requestAnimationFrame(() => {
    liveStatus.textContent = message;
  });
}

// ---------------------------------------------------------------------------
// 1. Dark mode toggle (two-state override keyed to <meta name="color-scheme">)
// ---------------------------------------------------------------------------
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const themeToggleBtn = document.getElementById('theme-toggle');
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function getRenderedScheme() {
  const current = colorSchemeMeta?.content;
  if (current === 'dark' || current === 'light') return current;
  return darkMedia.matches ? 'dark' : 'light';
}

function applyStoredScheme(value) {
  if (!colorSchemeMeta) return;
  colorSchemeMeta.content = value === 'light' || value === 'dark' ? value : 'light dark';
}

themeToggleBtn?.addEventListener('click', () => {
  const target = getRenderedScheme() === 'dark' ? 'light' : 'dark';
  const systemScheme = darkMedia.matches ? 'dark' : 'light';

  try {
    if (target === systemScheme) {
      localStorage.removeItem('color-scheme');
      applyStoredScheme('light dark');
    } else {
      localStorage.setItem('color-scheme', target);
      applyStoredScheme(target);
    }
  } catch {
    applyStoredScheme(target === systemScheme ? 'light dark' : target);
  }
  announce(`Switched to ${target} theme`);
});

window.addEventListener('storage', (event) => {
  if (event.key !== 'color-scheme') return;
  applyStoredScheme(event.newValue ?? 'light dark');
});

// ---------------------------------------------------------------------------
// 2. Responsive Navbar (measure natural inline width, toggle popover mode)
// ---------------------------------------------------------------------------
const siteHeader = document.querySelector('.site-header');
const headerInner = document.querySelector('.header-inner');
const siteMenu = document.getElementById('site-menu');

let isUpdatingNav = false;
function syncNavbarLayout() {
  if (!siteHeader || !headerInner || !siteMenu || isUpdatingNav) return;
  isUpdatingNav = true;

  const wasOpen = siteMenu.matches(':popover-open');
  if (wasOpen && typeof siteMenu.hidePopover === 'function') {
    try {
      siteMenu.hidePopover();
    } catch {}
  }

  siteHeader.classList.add('is-measuring', 'is-wide');
  siteMenu.removeAttribute('popover');
  const fitsInline = headerInner.scrollWidth <= headerInner.clientWidth;
  siteHeader.classList.toggle('is-wide', fitsInline);

  if (!fitsInline) {
    siteMenu.setAttribute('popover', 'auto');
    if (wasOpen && typeof siteMenu.showPopover === 'function') {
      try {
        siteMenu.showPopover();
      } catch {}
    }
  }

  requestAnimationFrame(() => {
    siteHeader.classList.remove('is-measuring');
    isUpdatingNav = false;
  });
}

if (siteHeader && headerInner && siteMenu && typeof ResizeObserver !== 'undefined') {
  const navObserver = new ResizeObserver(() => syncNavbarLayout());
  navObserver.observe(siteHeader);
  navObserver.observe(siteMenu);
  syncNavbarLayout();
}

siteMenu?.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest('a[href^="#"]');
  if (link && siteMenu.matches(':popover-open') && typeof siteMenu.hidePopover === 'function') {
    try {
      siteMenu.hidePopover();
    } catch {}
  }
});

// ---------------------------------------------------------------------------
// 3. Accessible Tabs (selection follows focus, beforematch, roving fallback)
// ---------------------------------------------------------------------------
const supportsFocusGroup = Object.hasOwn(HTMLElement.prototype, 'focusGroup');

function initTabGroup(container) {
  const tablist = container.querySelector('[role="tablist"]');
  const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
  const panels = Array.from(container.querySelectorAll('[role="tabpanel"]'));
  if (!tablist || tabs.length === 0 || panels.length === 0) return;

  function activateTab(nextTab, { focus = false } = {}) {
    for (const tab of tabs) {
      const selected = tab === nextTab;
      tab.setAttribute('aria-selected', String(selected));
      tab.toggleAttribute('focusgroupstart', selected);
      if (!supportsFocusGroup) {
        tab.tabIndex = selected ? 0 : -1;
      }
    }

    for (const panel of panels) {
      const ownsPanel = panel.getAttribute('aria-labelledby') === nextTab.id;
      if (ownsPanel) {
        panel.removeAttribute('hidden');
      } else {
        panel.hidden = 'until-found';
      }
    }

    try {
      nextTab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    } catch {
      nextTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    if (focus) {
      nextTab.focus();
    }
  }

  // Ensure initial roving tabindex when native focusgroup is unsupported
  if (!supportsFocusGroup) {
    for (const tab of tabs) {
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
    }
  }

  tablist.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const tab = event.target.closest('[role="tab"]');
    if (!tab || !tabs.includes(tab)) return;
    activateTab(tab);
  });

  tablist.addEventListener('keydown', (event) => {
    if (!(event.target instanceof Element)) return;
    const current = event.target.closest('[role="tab"]');
    if (!current) return;

    const index = tabs.indexOf(current);
    if (index === -1) return;

    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;

    if (nextIndex !== -1) {
      event.preventDefault();
      activateTab(tabs[nextIndex], { focus: true });
    }
  });

  for (const panel of panels) {
    panel.addEventListener('beforematch', () => {
      const tabId = panel.getAttribute('aria-labelledby');
      const matchingTab = tabs.find((t) => t.id === tabId);
      if (matchingTab) activateTab(matchingTab);
    });
  }
}

for (const group of document.querySelectorAll('[data-tabs]')) {
  initTabGroup(group);
}

// ---------------------------------------------------------------------------
// 4. Live PR Verdict Preview Switcher
// ---------------------------------------------------------------------------
const PREVIEW_STATES = {
  pass: {
    status: 'pass',
    badge: 'Passed',
    alert: null,
    summary: {
      lines: '91.1% (1552/1703)',
      branches: '78.4% (386/492)',
      functions: '96.2% (75/78)',
      diff: '94.4% (34/36)',
      statusLabel: 'Pass',
    },
    files: [
      { path: 'src/core/evaluator.ts', diff: '100.0% (18/18)', uncovered: '-' },
      { path: 'src/core/runner.ts', diff: '88.9% (16/18)', uncovered: '142-143' },
    ],
  },
  warn: {
    status: 'warn',
    badge: 'Thresholds not met (warn only)',
    alert: {
      severity: 'warn',
      title: 'Threshold Violations (enforce: false)',
      items: ['Overall: PR diff line coverage 72.2% < 90%'],
    },
    summary: {
      lines: '84.5% (1439/1703)',
      branches: '73.2% (360/492)',
      functions: '91.0% (71/78)',
      diff: '72.2% (26/36)',
      statusLabel: 'Warn',
    },
    files: [
      { path: 'src/core/evaluator.ts', diff: '88.9% (16/18)', uncovered: '64-65' },
      { path: 'src/core/runner.ts', diff: '55.6% (10/18)', uncovered: '110-115, 142-143' },
    ],
  },
  fail: {
    status: 'fail',
    badge: 'Failed',
    alert: {
      severity: 'fail',
      title: 'Threshold Violations (merge blocked)',
      items: [
        'Overall: line coverage 74.0% < 80%',
        'Overall: PR diff line coverage 52.8% < 90%',
      ],
    },
    summary: {
      lines: '74.0% (1260/1703)',
      branches: '65.0% (320/492)',
      functions: '84.6% (66/78)',
      diff: '52.8% (19/36)',
      statusLabel: 'Fail',
    },
    files: [
      { path: 'src/core/evaluator.ts', diff: '66.7% (12/18)', uncovered: '58-63' },
      { path: 'src/core/runner.ts', diff: '38.9% (7/18)', uncovered: '92-99, 142-144' },
    ],
  },
};

const previewButtons = Array.from(document.querySelectorAll('[data-preview-state]'));
const previewBadge = document.getElementById('preview-badge');
const previewAlert = document.getElementById('preview-alert');
const previewSummaryBody = document.getElementById('preview-summary-body');
const previewDiffBody = document.getElementById('preview-diff-body');

function renderPreview(stateKey) {
  const data = PREVIEW_STATES[stateKey];
  if (!data || !previewBadge || !previewAlert || !previewSummaryBody || !previewDiffBody) return;

  for (const btn of previewButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.previewState === stateKey));
  }

  previewBadge.dataset.status = data.status;
  previewBadge.textContent = data.badge;

  if (data.alert) {
    previewAlert.hidden = false;
    previewAlert.dataset.severity = data.alert.severity;
    previewAlert.replaceChildren();
    const strong = document.createElement('strong');
    strong.textContent = data.alert.title;
    const list = document.createElement('ul');
    for (const item of data.alert.items) {
      const li = document.createElement('li');
      li.textContent = item;
      list.append(li);
    }
    previewAlert.append(strong, list);
  } else {
    previewAlert.hidden = true;
    previewAlert.replaceChildren();
  }

  const s = data.summary;
  previewSummaryBody.replaceChildren();
  const sumRow = document.createElement('tr');
  const suiteHead = document.createElement('th');
  suiteHead.scope = 'row';
  suiteHead.textContent = 'Overall';
  sumRow.append(suiteHead);
  for (const [val, isNum] of [
    [s.lines, true],
    [s.branches, true],
    [s.functions, true],
    [s.diff, true],
    [s.statusLabel, false],
  ]) {
    const td = document.createElement('td');
    if (isNum) td.className = 'num';
    td.textContent = val;
    sumRow.append(td);
  }
  previewSummaryBody.append(sumRow);

  previewDiffBody.replaceChildren();
  for (const file of data.files) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.scope = 'row';
    const pathCode = document.createElement('code');
    pathCode.textContent = file.path;
    th.append(pathCode);

    const diffTd = document.createElement('td');
    diffTd.className = 'num';
    diffTd.textContent = file.diff;

    const uncovTd = document.createElement('td');
    if (file.uncovered === '-') {
      uncovTd.textContent = '-';
    } else {
      const uncovCode = document.createElement('code');
      uncovCode.textContent = file.uncovered;
      uncovTd.append(uncovCode);
    }

    tr.append(th, diffTd, uncovTd);
    previewDiffBody.append(tr);
  }
}

for (const btn of previewButtons) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.previewState;
    if (key) renderPreview(key);
  });
}

// ---------------------------------------------------------------------------
// 5. Copy Buttons
// ---------------------------------------------------------------------------
document.addEventListener('click', async (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('[data-copy-target]');
  if (!button) return;
  const targetId = button.getAttribute('data-copy-target');
  const target = targetId ? document.getElementById(targetId) : null;
  if (!target) return;

  try {
    await navigator.clipboard.writeText(target.textContent ?? '');
    const original = button.textContent;
    button.textContent = 'Copied';
    announce('Copied configuration snippet to clipboard');
    setTimeout(() => {
      button.textContent = original;
    }, 1800);
  } catch {
    announce('Clipboard permission unavailable');
  }
});

// ---------------------------------------------------------------------------
// 6. Interactive Configurator
// ---------------------------------------------------------------------------
const PRESETS = {
  vitest: {
    files: 'coverage/lcov.info',
    format: 'auto',
    include: 'src/**/*.ts',
    exclude: '**/*.test.ts, **/*.generated.ts',
    ghaSetup: [
      '      - uses: actions/setup-node@v4',
      '        with:',
      '          node-version: 24',
      '          cache: npm',
      '      - run: npm ci',
      '      - run: npx vitest run --coverage --coverage.reporter=lcov',
    ],
    adoSetup: [
      '  - task: NodeTool@0',
      '    inputs:',
      "      versionSpec: '20.x'",
      '',
      '  - script: npm ci && npx vitest run --coverage --coverage.reporter=lcov',
      '    displayName: Run tests with coverage',
    ],
    needsCheckoutInVerdict: false,
  },
  'jest-json': {
    files: 'coverage/coverage-final.json',
    format: 'istanbul',
    include: 'src/**/*.{ts,tsx,js,jsx}',
    exclude: '**/*.test.*, **/*.generated.*',
    ghaSetup: [
      '      - uses: actions/setup-node@v4',
      '        with:',
      '          node-version: 24',
      '          cache: npm',
      '      - run: npm ci',
      '      - run: npx jest --coverage --coverageReporters=json',
    ],
    adoSetup: [
      '  - task: NodeTool@0',
      '    inputs:',
      "      versionSpec: '20.x'",
      '',
      '  - script: npm ci && npx jest --coverage --coverageReporters=json',
      '    displayName: Run Jest with coverage',
    ],
    needsCheckoutInVerdict: false,
  },
  python: {
    files: 'coverage.xml',
    format: 'cobertura',
    include: 'src/**/*.py',
    exclude: 'tests/**, **/migrations/**',
    ghaSetup: [
      '      - uses: actions/setup-python@v5',
      '        with:',
      "          python-version: '3.12'",
      '      - run: pip install -r requirements.txt pytest pytest-cov',
      '      - run: pytest --cov=src --cov-branch --cov-report=xml:coverage.xml',
    ],
    adoSetup: [
      '  - script: pip install -r requirements.txt pytest pytest-cov && pytest --cov=src --cov-branch --cov-report=xml:coverage.xml',
      '    displayName: Run pytest with coverage',
    ],
    needsCheckoutInVerdict: false,
  },
  'dotnet-cobertura': {
    files: 'TestResults/**/coverage.cobertura.xml',
    format: 'cobertura',
    include: 'src/**/*.cs',
    exclude: '**/*.Designer.cs',
    ghaSetup: [
      '      - uses: actions/setup-dotnet@v4',
      '        with:',
      "          dotnet-version: '8.0.x'",
      '      - run: dotnet test --collect:"XPlat Code Coverage" --results-directory TestResults',
    ],
    adoSetup: [
      '  - script: dotnet test --collect:"XPlat Code Coverage" --results-directory TestResults',
      '    displayName: Run .NET tests',
    ],
    needsCheckoutInVerdict: false,
  },
  'java-gradle': {
    files: '**/build/reports/jacoco/test/jacocoTestReport.xml',
    format: 'jacoco',
    include: 'src/main/**/*.java',
    exclude: '**/generated/**, **/*Application.java',
    ghaSetup: [
      '      - uses: actions/setup-java@v4',
      '        with:',
      '          distribution: temurin',
      '          java-version: 21',
      '      - run: ./gradlew test jacocoTestReport',
    ],
    adoSetup: [
      '  - script: ./gradlew test jacocoTestReport',
      '    displayName: Run Gradle tests',
    ],
    needsCheckoutInVerdict: true,
  },
  go: {
    files: 'coverage.out',
    format: 'gocover',
    include: '**/*.go',
    exclude: '**/*_mock.go, **/*_test.go',
    ghaSetup: [
      '      - uses: actions/setup-go@v5',
      '        with:',
      "          go-version: '1.23'",
      '      - run: go test -covermode=count -coverprofile=coverage.out ./...',
    ],
    adoSetup: [
      '  - script: go test -covermode=count -coverprofile=coverage.out ./...',
      '    displayName: Run Go tests',
    ],
    needsCheckoutInVerdict: false,
  },
  'dotnet-opencover': {
    files: '**/coverage.opencover.xml',
    format: 'opencover',
    include: 'src/**/*.cs',
    exclude: '**/*.Designer.cs',
    ghaSetup: [
      '      - uses: actions/setup-dotnet@v4',
      '        with:',
      "          dotnet-version: '8.0.x'",
      '      - run: dotnet test /p:AltCover=true /p:AltCoverXmlReport=coverage.opencover.xml',
    ],
    adoSetup: [
      '  - script: dotnet test /p:AltCover=true /p:AltCoverXmlReport=coverage.opencover.xml',
      '    displayName: Run OpenCover tests',
    ],
    needsCheckoutInVerdict: false,
  },
};

const configForm = document.getElementById('config-form');
const outputFilename = document.getElementById('cfg-output-filename');
const outputCode = document.getElementById('cfg-output-code');
const outputNote = document.getElementById('cfg-output-note');

const els = {
  platform: document.getElementById('cfg-platform'),
  preset: document.getElementById('cfg-preset'),
  files: document.getElementById('cfg-files'),
  format: document.getElementById('cfg-format'),
  minLine: document.getElementById('cfg-min-line'),
  minBranch: document.getElementById('cfg-min-branch'),
  minFunction: document.getElementById('cfg-min-function'),
  minDiffLine: document.getElementById('cfg-min-diff-line'),
  minDiffBranch: document.getElementById('cfg-min-diff-branch'),
  include: document.getElementById('cfg-include'),
  exclude: document.getElementById('cfg-exclude'),
  title: document.getElementById('cfg-title'),
  reportId: document.getElementById('cfg-report-id'),
  enforce: document.getElementById('cfg-enforce'),
  failOnEmpty: document.getElementById('cfg-fail-on-empty'),
  comment: document.getElementById('cfg-comment'),
  ignoreRepoConfig: document.getElementById('cfg-ignore-repo-config'),
  pinSha: document.getElementById('cfg-pin-sha'),
  useGithubApp: document.getElementById('cfg-use-github-app'),
};

function parseList(raw) {
  const out = [];
  let buf = '';
  let depth = 0;

  for (const ch of raw) {
    if (ch === '\r') continue;
    if (ch === '\n') {
      const part = buf.trim();
      if (part) out.push(part);
      buf = '';
      depth = 0;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      const part = buf.trim();
      if (part) out.push(part);
      buf = '';
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

function clampPct(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return '';
  return String(Math.min(100, Math.max(0, num)));
}

function quoteIfWildcard(val) {
  return /[*?{}\[\]:#]/.test(val) ? `'${val}'` : val;
}

function formatYamlListInput(key, items, indent) {
  if (items.length === 0) return [];
  if (items.length === 1) {
    return [`${indent}${key}: ${quoteIfWildcard(items[0])}`];
  }
  return [`${indent}${key}: |`, ...items.map((item) => `${indent}  ${item}`)];
}

function buildActionWithLines(state, indent) {
  const lines = [];
  lines.push(...formatYamlListInput('files', state.files, indent));
  if (state.format !== 'auto') {
    lines.push(`${indent}format: ${state.format}`);
  }
  if (state.ignoreRepoConfig) {
    lines.push(`${indent}config: none`);
  }
  lines.push(...formatYamlListInput('include', state.include, indent));
  lines.push(...formatYamlListInput('exclude', state.exclude, indent));
  if (state.title && state.title !== 'Test Verdict') {
    lines.push(`${indent}title: ${quoteIfWildcard(state.title)}`);
  }
  if (state.reportId && state.reportId !== 'default') {
    lines.push(`${indent}report-id: ${quoteIfWildcard(state.reportId)}`);
  }
  for (const [key, val] of [
    ['min-line', state.minLine],
    ['min-branch', state.minBranch],
    ['min-function', state.minFunction],
    ['min-diff-line', state.minDiffLine],
    ['min-diff-branch', state.minDiffBranch],
  ]) {
    if (val !== '') lines.push(`${indent}${key}: ${val}`);
  }
  if (!state.enforce) lines.push(`${indent}enforce: false`);
  if (!state.failOnEmpty) lines.push(`${indent}fail-on-empty: false`);
  if (!state.comment) lines.push(`${indent}comment: false`);
  return lines;
}

function generateSnippet(state) {
  const usesRef = state.pinSha ? ACTION_SHA : ACTION_TAG;
  const presetInfo = PRESETS[state.preset] ?? PRESETS.vitest;
  const firstGlob = state.files[0] ?? 'coverage/lcov.info';
  const guardExpr = `if: \${{ !cancelled() && hashFiles('${firstGlob}') != '' }}`;

  if (state.platform === 'gha-hardened') {
    const isWildcardReport = /[*?\[\]{}]/.test(firstGlob);
    const artifactPathLines =
      state.files.length === 1
        ? [`          path: ${quoteIfWildcard(firstGlob)}`]
        : ['          path: |', ...state.files.map((f) => `            ${f}`)];

    const verdictDownloadPath = isWildcardReport || state.files.length > 1 ? '.' : firstGlob.includes('/') ? firstGlob.slice(0, firstGlob.lastIndexOf('/')) : '.';
    const verdictCheckout = presetInfo.needsCheckoutInVerdict
      ? ['      - uses: actions/checkout@v4', '        with:', '          persist-credentials: false']
      : [];

    const permLine = state.useGithubApp ? '      id-token: write' : '      pull-requests: write';
    const ghaHardenedNote = state.useGithubApp
      ? 'Two-job layout using the hosted test-verdict-bot GitHub App via OIDC (id-token: write). Install the app at https://github.com/apps/test-verdict-bot first.'
      : 'Two-job layout isolates pull-requests: write away from npm/yarn install and test scripts. Uses persist-credentials: false and hashFiles(...) guards.';

    return {
      filename: '.github/workflows/coverage.yml',
      note: ghaHardenedNote,
      code: [
        'name: Coverage Gate',
        '',
        'on:',
        '  pull_request:',
        '',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    permissions:',
        '      contents: read',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '        with:',
        '          persist-credentials: false',
        ...presetInfo.ghaSetup,
        `      - ${guardExpr}`,
        '        uses: actions/upload-artifact@v4',
        '        with:',
        '          name: coverage-report',
        ...artifactPathLines,
        '          retention-days: 1',
        '',
        '  verdict:',
        '    needs: test',
        '    runs-on: ubuntu-latest',
        '    permissions:',
        '      contents: read',
        ...(state.comment ? [permLine] : []),
        '    steps:',
        ...verdictCheckout,
        '      - uses: actions/download-artifact@v4',
        '        with:',
        '          name: coverage-report',
        ...(verdictDownloadPath !== '.' ? [`          path: ${verdictDownloadPath}`] : []),
        `      - ${guardExpr}`,
        `        uses: ${usesRef}`,
        '        with:',
        ...buildActionWithLines(state, '          '),
      ].join('\n'),
    };
  }

  if (state.platform === 'gha-single') {
    const singlePermLine = state.useGithubApp ? '  id-token: write' : '  pull-requests: write';
    const ghaSingleNote = state.useGithubApp
      ? 'Single-job workflow using the hosted test-verdict-bot GitHub App via OIDC (id-token: write). Install the app at https://github.com/apps/test-verdict-bot first.'
      : 'Single-job workflow with persist-credentials: false and a hashFiles(...) guard so crashed tests do not trigger a second red step.';

    return {
      filename: '.github/workflows/coverage.yml',
      note: ghaSingleNote,
      code: [
        'name: Coverage Gate',
        '',
        'on:',
        '  pull_request:',
        '',
        'permissions:',
        '  contents: read',
        ...(state.comment ? [singlePermLine] : []),
        '',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '        with:',
        '          persist-credentials: false',
        ...presetInfo.ghaSetup,
        `      - ${guardExpr}`,
        `        uses: ${usesRef}`,
        '        with:',
        ...buildActionWithLines(state, '          '),
      ].join('\n'),
    };
  }

  if (state.platform === 'ado') {
    const inputs = [];
    inputs.push(...formatYamlListInput('files', state.files, '      '));
    if (state.format !== 'auto') inputs.push(`      format: ${state.format}`);
    if (state.ignoreRepoConfig) inputs.push('      config: none');
    inputs.push(...formatYamlListInput('exclude', state.exclude, '      '));
    if (state.title && state.title !== 'Test Verdict') inputs.push(`      title: ${quoteIfWildcard(state.title)}`);
    if (state.reportId && state.reportId !== 'default') inputs.push(`      reportId: ${quoteIfWildcard(state.reportId)}`);
    for (const [key, val] of [
      ['minLine', state.minLine],
      ['minBranch', state.minBranch],
      ['minFunction', state.minFunction],
      ['minDiffLine', state.minDiffLine],
      ['minDiffBranch', state.minDiffBranch],
    ]) {
      if (val !== '') inputs.push(`      ${key}: '${val}'`);
    }
    if (!state.enforce) inputs.push('      enforce: false');
    if (!state.failOnEmpty) inputs.push('      failOnEmpty: false');
    if (!state.comment) inputs.push('      comment: false');

    return {
      filename: 'azure-pipelines.yml',
      note: 'Uses fetchDepth: 0 so System.PullRequest.TargetBranch git history is available for PR diff coverage. Note: TestVerdict@1 uses exclude (include is GitHub/CLI/YAML).',
      code: [
        'trigger:',
        '  - main',
        '',
        'pr:',
        '  - main',
        '',
        'pool:',
        '  vmImage: ubuntu-latest',
        '',
        'steps:',
        '  - checkout: self',
        '    fetchDepth: 0',
        '',
        ...presetInfo.adoSetup,
        '',
        '  - task: TestVerdict@1',
        '    inputs:',
        ...inputs,
      ].join('\n'),
    };
  }

  if (state.platform === 'cli') {
    const args = ['npx test-verdict'];
    for (const f of state.files) args.push(`  --files "${f}"`);
    if (state.format !== 'auto') args.push(`  --format ${state.format}`);
    if (state.ignoreRepoConfig) args.push('  --no-config');
    for (const inc of state.include) args.push(`  --include "${inc}"`);
    for (const exc of state.exclude) args.push(`  --exclude "${exc}"`);
    if (state.title && state.title !== 'Test Verdict') args.push(`  --title "${state.title}"`);
    if (state.reportId && state.reportId !== 'default') args.push(`  --report-id "${state.reportId}"`);
    for (const [flag, val] of [
      ['--min-line', state.minLine],
      ['--min-branch', state.minBranch],
      ['--min-function', state.minFunction],
      ['--min-diff-line', state.minDiffLine],
      ['--min-diff-branch', state.minDiffBranch],
    ]) {
      if (val !== '') args.push(`  ${flag} ${val}`);
    }
    if (state.minDiffLine !== '' || state.minDiffBranch !== '') {
      args.push('  --diff-base origin/main');
    }
    if (!state.enforce) args.push('  --no-enforce');
    if (!state.failOnEmpty) args.push('  --no-fail-on-empty');
    args.push('  --markdown');

    return {
      filename: 'terminal',
      note: 'Run locally, in pre-push hooks, or in GitLab CI, Buildkite, CircleCI, and Jenkins. Use --json instead of --markdown for machine-readable output.',
      code: args.join(' \\\n'),
    };
  }

  // .test-verdict.yml
  const ymlLines = [];
  ymlLines.push(`title: ${quoteIfWildcard(state.title || 'Test Verdict')}`);
  if (state.reportId && state.reportId !== 'default') {
    ymlLines.push(`report-id: ${quoteIfWildcard(state.reportId)}`);
  }
  if (state.files.length > 0) {
    ymlLines.push('files:');
    for (const f of state.files) ymlLines.push(`  - ${JSON.stringify(f)}`);
  }
  if (state.format !== 'auto') ymlLines.push(`format: ${state.format}`);
  if (state.include.length > 0) {
    ymlLines.push('include:');
    for (const inc of state.include) ymlLines.push(`  - ${JSON.stringify(inc)}`);
  }
  if (state.exclude.length > 0) {
    ymlLines.push('exclude:');
    for (const exc of state.exclude) ymlLines.push(`  - ${JSON.stringify(exc)}`);
  }
  const thresholdEntries = [
    ['min-line', state.minLine],
    ['min-branch', state.minBranch],
    ['min-function', state.minFunction],
    ['min-diff-line', state.minDiffLine],
    ['min-diff-branch', state.minDiffBranch],
  ].filter(([, v]) => v !== '');
  if (thresholdEntries.length > 0) {
    ymlLines.push('thresholds:');
    for (const [k, v] of thresholdEntries) ymlLines.push(`  ${k}: ${v}`);
  }
  ymlLines.push(`enforce: ${state.enforce}`);
  ymlLines.push(`fail-on-empty: ${state.failOnEmpty}`);

  return {
    filename: '.test-verdict.yml',
    note: 'Place at your repository root (or pass a custom path via config:). Workflow inputs override file settings and enforce threshold floors.',
    code: ymlLines.join('\n'),
  };
}

function updateConfigurator() {
  if (!outputFilename || !outputCode || !outputNote) return;

  const platform = els.platform.value;
  const isGha = platform === 'gha-hardened' || platform === 'gha-single';
  const isCli = platform === 'cli';
  const isYml = platform === 'yml';
  const isAdo = platform === 'ado';

  els.pinSha.disabled = !isGha;
  els.comment.disabled = isCli || isYml;
  els.useGithubApp.disabled = !isGha || !els.comment.checked;
  els.ignoreRepoConfig.disabled = isYml;
  els.include.disabled = isAdo;

  const state = {
    platform,
    preset: els.preset.value,
    files: parseList(els.files.value),
    format: els.format.value,
    minLine: clampPct(els.minLine.value),
    minBranch: clampPct(els.minBranch.value),
    minFunction: clampPct(els.minFunction.value),
    minDiffLine: clampPct(els.minDiffLine.value),
    minDiffBranch: clampPct(els.minDiffBranch.value),
    include: parseList(els.include.value),
    exclude: parseList(els.exclude.value),
    title: els.title.value.trim() || 'Test Verdict',
    reportId: els.reportId.value.trim() || 'default',
    enforce: els.enforce.checked,
    failOnEmpty: els.failOnEmpty.checked,
    comment: els.comment.checked,
    ignoreRepoConfig: els.ignoreRepoConfig.checked,
    pinSha: els.pinSha.checked,
    useGithubApp: Boolean(els.useGithubApp?.checked && !els.useGithubApp.disabled),
  };

  if (state.files.length === 0) {
    state.files = [PRESETS[state.preset]?.files ?? 'coverage/lcov.info'];
  }

  const generated = generateSnippet(state);
  outputFilename.textContent = generated.filename;
  outputCode.textContent = generated.code;
  outputNote.textContent = generated.note;
}

els.preset?.addEventListener('change', () => {
  const preset = PRESETS[els.preset.value];
  if (!preset) return;
  els.files.value = preset.files;
  els.format.value = preset.format;
  els.include.value = preset.include;
  els.exclude.value = preset.exclude;
  updateConfigurator();
});

configForm?.addEventListener('input', updateConfigurator);
configForm?.addEventListener('change', updateConfigurator);

document.getElementById('cfg-reset')?.addEventListener('click', () => {
  els.platform.value = 'gha-hardened';
  els.preset.value = 'vitest';
  const p = PRESETS.vitest;
  els.files.value = p.files;
  els.format.value = p.format;
  els.minLine.value = '80';
  els.minBranch.value = '';
  els.minFunction.value = '';
  els.minDiffLine.value = '90';
  els.minDiffBranch.value = '';
  els.include.value = p.include;
  els.exclude.value = p.exclude;
  els.title.value = 'Test Verdict';
  els.reportId.value = 'default';
  els.enforce.checked = true;
  els.failOnEmpty.checked = true;
  els.comment.checked = true;
  els.ignoreRepoConfig.checked = true;
  els.pinSha.checked = true;
  els.useGithubApp.checked = false;
  updateConfigurator();
  announce('Reset configurator to recommended defaults');
});

updateConfigurator();
