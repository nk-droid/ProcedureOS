/// <reference types="node" />
/**
 * UI smoke (`pnpm ui:smoke`): renders the real production Custom UI bundles in headless Chrome.
 * Vitest/jsdom cannot see bundler-level failures such as a CommonJS default export arriving as
 * `{ default }` (React error #130), so this serves `apps/forge/static/<entry>/` as-is, fakes the
 * Forge bridge (`globalThis.__bridge.callBridge`) with the dev harness fixtures, and fails on an
 * uncaught exception, a React console error, an empty `#root` or a missing landmark.
 *
 * Build first: `pnpm turbo run build --filter=@procedureos/web`.
 * Env: `CHROME_PATH` (browser), `UI_SMOKE_SKIP_NO_CHROME=1` (exit 0 when there is no Chrome),
 * `UI_SMOKE_SHOTS` (screenshot folder, default `apps/web/.ui-smoke`), `UI_SMOKE_TIMEOUT_MS`.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROLE_TEMPLATES,
  PERMISSION_KEYS,
  TENANT_ADMIN_IMPLIES,
} from '@procedureos/contracts';
import type { PermissionKey, RoleTemplateKey, TenantCapabilityState } from '@procedureos/contracts';
import { harnessTransport, setHarnessDraftingShape } from '../src/app/harness/transport.js';

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const STATIC_ROOT = here('../../forge/static');
const SHOTS = process.env['UI_SMOKE_SHOTS'] ?? here('../.ui-smoke');
const TIMEOUT_MS = Number(process.env['UI_SMOKE_TIMEOUT_MS'] ?? '15000');

const en = JSON.parse(readFileSync(here('../src/i18n/messages/en.json'), 'utf8')) as Record<
  string,
  string
>;
const text = (id: string): string => {
  const value = en[id];
  if (value === undefined) throw new Error(`ui-smoke: unknown message id ${id}`);
  return value;
};

type Scenario = {
  readonly name: string;
  readonly entry: 'workspace' | 'issue-panel' | 'macro' | 'admin';
  readonly context: Record<string, unknown>;
  readonly path: string;
  /** Capability override; `undefined` keeps the harness fixture. */
  readonly tenant?: Readonly<Partial<Record<PermissionKey, TenantCapabilityState>>>;
  /** CSS selector the landmarks must appear in; default the whole `#root`. */
  readonly within?: string;
  /** Strings that must all appear in the page text. */
  readonly landmarks: readonly string[];
  /** `localStorage` entries set before the page loads (for example the sample-mode choice). */
  readonly storage?: Readonly<Record<string, string>>;
  /** Which drafting run the harness serves: running, succeeded or skeleton. */
  readonly draftingShape?: string;
  /** Label of a button to click once the landmarks show, before the screenshot. */
  readonly click?: string;
  /** Strings that must appear after the click. */
  readonly afterClick?: readonly string[];
};

const BASE_CONTEXT = {
  locale: 'en-US',
  timezone: 'UTC',
  cloudId: 'smoke-cloud',
  accountId: 'smoke-account',
  environmentType: 'DEVELOPMENT',
};

/** Tenant-level capabilities for a principal holding the default templates (see navModel tests). */
function capsFor(...templates: readonly RoleTemplateKey[]): Record<string, TenantCapabilityState> {
  const tenant: Partial<Record<PermissionKey, TenantCapabilityState>> = {};
  for (const key of PERMISSION_KEYS) tenant[key] = 'DENIED';
  for (const template of templates) {
    for (const grant of DEFAULT_ROLE_TEMPLATES[template]) {
      const implied = grant.key === 'tenant.admin' ? TENANT_ADMIN_IMPLIES : [];
      for (const key of [grant.key, ...implied]) {
        const state = key !== grant.key || grant.constraint === 'ANY' ? 'ALLOWED' : 'CONDITIONAL';
        if (tenant[key] !== 'ALLOWED') tenant[key] = state;
      }
    }
  }
  return tenant;
}

const nav = (...ids: readonly string[]): string[] => ids.map(text);
const WORKSPACE = (name: string, extra: Partial<Scenario>): Scenario => ({
  name,
  entry: 'workspace',
  context: {
    ...BASE_CONTEXT,
    moduleKey: 'pos-workspace',
    extension: { type: 'jira:globalPage' },
  },
  path: '/overview',
  landmarks: [],
  ...extra,
});

const SCENARIOS: readonly Scenario[] = [
  WORKSPACE('workspace', {
    landmarks: [
      text('pos.shell.productName'),
      text('pos.route.overview.title'),
      text('pos.system.title'),
      text('pos.system.connected'),
    ],
  }),
  {
    name: 'issue-panel',
    entry: 'issue-panel',
    context: {
      ...BASE_CONTEXT,
      moduleKey: 'pos-issue-panel',
      extension: { type: 'jira:issuePanel', issue: { id: '10001', key: 'DEMO-1' } },
    },
    path: '/',
    landmarks: [text('pos.issuePanel.start.title')],
  },
  {
    name: 'macro',
    entry: 'macro',
    context: { ...BASE_CONTEXT, moduleKey: 'pos-macro', extension: { type: 'macro' } },
    path: '/',
    landmarks: [text('pos.shell.comingSoon.title')],
  },
  {
    name: 'admin',
    entry: 'admin',
    context: {
      ...BASE_CONTEXT,
      moduleKey: 'pos-admin',
      extension: { type: 'jira:adminPage' },
    },
    path: '/',
    landmarks: [text('pos.shell.comingSoon.title')],
  },
  // The COMPACT_3 demo personas (docs/DEMO-FIXTURES.md Part B): the menu must reach the screens of
  // each persona's beats (inside Forge there is no address bar).
  WORKSPACE('persona U1 (author)', {
    within: 'nav',
    tenant: capsFor('PROCEDURE_AUTHOR', 'PROCEDURE_OWNER', 'PARTICIPANT'),
    landmarks: nav(
      'pos.route.overview.title',
      'pos.route.procedures.title',
      'pos.route.designer.title',
      'pos.route.executions.title',
      'pos.route.tasks.title',
    ),
  }),
  WORKSPACE('persona U2 (reviewer/approver)', {
    within: 'nav',
    tenant: capsFor('PROCEDURE_REVIEWER', 'APPROVER'),
    landmarks: nav(
      'pos.route.overview.title',
      'pos.route.procedures.title',
      'pos.route.executions.title',
      'pos.route.approvals.title',
    ),
  }),
  WORKSPACE('persona U3 (publisher)', {
    within: 'nav',
    tenant: capsFor('PUBLISHER_CONTROL_OWNER', 'APPROVER'),
    landmarks: nav(
      'pos.route.overview.title',
      'pos.route.procedures.title',
      'pos.route.designer.title',
      'pos.route.executions.title',
      'pos.route.approvals.title',
    ),
  }),
  WORKSPACE('persona admin', {
    within: 'nav',
    tenant: capsFor('ORG_ADMIN'),
    landmarks: nav(
      'pos.route.overview.title',
      'pos.route.procedures.title',
      'pos.route.integrations.title',
      'pos.route.admin.title',
    ),
  }),
  // The AI drafter's run view (judge path B5).
  WORKSPACE('draft run running', {
    path: '/sources/src_01JHARNESS0000000000000000',
    draftingShape: 'running',
    landmarks: [text('pos.drafting.panel.title')],
    click: text('pos.drafting.runs.view'),
    afterClick: [text('pos.drafting.run.stage.rules'), text('pos.drafting.run.stage.grounding')],
  }),
  WORKSPACE('draft run succeeded', {
    path: '/sources/src_01JHARNESS0000000000000000',
    draftingShape: 'succeeded',
    landmarks: [text('pos.drafting.panel.title')],
    click: text('pos.drafting.runs.view'),
    afterClick: [text('pos.drafting.review.kind.unboundRole'), text('pos.drafting.run.open')],
  }),
  WORKSPACE('draft run skeleton', {
    path: '/sources/src_01JHARNESS0000000000000000',
    draftingShape: 'skeleton',
    landmarks: [text('pos.drafting.panel.title')],
    click: text('pos.drafting.runs.view'),
    afterClick: [text('pos.drafting.fallback.aiNotConfigured')],
  }),
  // The sample workspace (judge path A): entry card, banner with persona switcher, checklist.
  WORKSPACE('sample entry', {
    landmarks: [text('pos.sample.entry.title'), text('pos.sample.entry.body')],
  }),
  WORKSPACE('sample loading', {
    landmarks: [text('pos.sample.entry.load')],
    click: text('pos.sample.entry.load'),
    afterClick: [text('pos.sample.entry.loading'), text('pos.sample.entry.loadingHint')],
  }),
  WORKSPACE('sample checklist', {
    storage: {
      'procedureos.sample': JSON.stringify({ mode: 'sample', persona: 'quality-reviewer' }),
    },
    landmarks: [text('pos.sample.banner.label'), text('pos.sample.checklist.title')],
  }),
  WORKSPACE('sample reset confirm', {
    storage: {
      'procedureos.sample': JSON.stringify({ mode: 'sample', persona: 'requester-author' }),
    },
    landmarks: [text('pos.sample.reset.action')],
    click: text('pos.sample.reset.action'),
    afterClick: [text('pos.sample.reset.question')],
  }),
];

// ---------------------------------------------------------------------------------------------

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

/** Serves one built entry folder and the node-side fake bridge endpoint. */
function startServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === '__smoke' && parts[1] === 'invoke') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void answerInvoke(
          url.searchParams.get('scenario') ?? '',
          JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as InvokePayload,
        ).then((out) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(out));
        });
      });
      return;
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const entry = parts[0] ?? '';
    const rel = normalize(parts.slice(1).join('/') || 'index.html');
    const root = join(STATIC_ROOT, entry);
    const file = join(root, rel);
    if (!file.startsWith(root + sep) || !existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: typeof address === 'object' && address !== null ? address.port : 0 });
    });
  });
}

type InvokePayload = { path?: string; body?: unknown; headers?: Record<string, string> };

async function answerInvoke(scenarioName: string, payload: InvokePayload) {
  const scenario = SCENARIOS.find((s) => s.name === scenarioName);
  const path = payload.path ?? '';
  const operation = path.slice(path.lastIndexOf('/') + 1);
  const request = {
    path: path as `/v1/query/${string}`,
    headers: payload.headers ?? {},
    body: (payload.body ?? {}) as Record<string, unknown>,
  };
  setHarnessDraftingShape(scenario?.draftingShape ?? 'succeeded');
  const response = await harnessTransport(request);
  let body = response.body as { ok?: boolean; result?: Record<string, unknown> };
  if (operation === 'getMyCapabilities' && scenario?.tenant !== undefined && body.result) {
    body = { ...body, result: { ...body.result, tenant: scenario.tenant, resources: [] } };
  }
  return {
    success: true,
    payload: {
      status: response.status ?? 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  };
}

/** Injected before any page script: the Forge bridge as `@forge/bridge` finds it. */
function bridgeSource(scenario: Scenario): string {
  return `(() => {
  for (const [k, v] of Object.entries(${JSON.stringify(scenario.storage ?? {})})) localStorage.setItem(k, v);
  const context = ${JSON.stringify(scenario.context)};
  const listeners = [];
  const history = {
    location: { pathname: ${JSON.stringify(scenario.path)}, search: '' },
    push(p) { const u = new URL(p, 'http://x'); this.location = { pathname: u.pathname, search: u.search }; listeners.forEach((l) => l(this.location)); },
    replace(p) { this.push(p); },
    goBack() {},
    listen(l) { listeners.push(l); return () => {}; },
  };
  globalThis.__bridge = {
    callBridge: async (name, payload) => {
      if (name === 'getContext') return context;
      if (name === 'createHistory') return history;
      if (name === 'invoke') {
        const r = await fetch('/__smoke/invoke?scenario=' + encodeURIComponent(${JSON.stringify(scenario.name)}), { method: 'POST', body: JSON.stringify(payload) });
        return r.json();
      }
      return undefined;
    },
  };
})();`;
}

// ---------------------------------------------------------------------------------------------

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

function findChrome(): string | undefined {
  const fromEnv = process.env['CHROME_PATH'];
  if (fromEnv !== undefined && fromEnv !== '') return existsSync(fromEnv) ? fromEnv : undefined;
  return CHROME_CANDIDATES.find((p) => existsSync(p));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Json = Record<string, unknown>;
type Listener = (method: string, params: Json) => void;

/** Reads a nested value from a DevTools message without trusting its shape. */
function dig(value: unknown, ...path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Json)[key];
  }
  return current;
}
const str = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? value.toString() : '';

type Cdp = {
  send(method: string, params?: Json): Promise<Json>;
  on(listener: Listener): void;
  close(): void;
};

async function connect(wsUrl: string): Promise<Cdp> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => {
      resolve();
    });
    ws.addEventListener('error', () => {
      reject(new Error('DevTools connection failed'));
    });
  });
  let id = 0;
  const pending = new Map<number, (m: Json) => void>();
  const listeners: Listener[] = [];
  ws.addEventListener('message', (event) => {
    const m = JSON.parse(String(event.data)) as Json;
    const messageId = m['id'];
    if (typeof messageId === 'number') pending.get(messageId)?.(m);
    else for (const l of listeners) l(str(m['method']), (dig(m, 'params') ?? {}) as Json);
  });
  return {
    send: (method, params = {}) =>
      new Promise((resolve) => {
        const n = ++id;
        pending.set(n, resolve);
        ws.send(JSON.stringify({ id: n, method, params }));
      }),
    on: (l) => listeners.push(l),
    close: () => {
      ws.close();
    },
  };
}

type Result = { name: string; ok: boolean; ms: number; problems: string[] };

async function runScenario(port: number, debugPort: number, scenario: Scenario): Promise<Result> {
  const started = Date.now();
  const problems: string[] = [];
  const target = (await (
    await fetch(`http://127.0.0.1:${String(debugPort)}/json/new?about:blank`, { method: 'PUT' })
  ).json()) as { id: string; webSocketDebuggerUrl: string };
  const cdp = await connect(target.webSocketDebuggerUrl);
  cdp.on((method, params) => {
    if (method === 'Runtime.exceptionThrown') {
      const description = str(dig(params, 'exceptionDetails', 'exception', 'description'));
      const detail =
        description !== '' ? description : str(dig(params, 'exceptionDetails', 'text'));
      problems.push(`uncaught exception: ${detail.split('\n')[0] ?? ''}`);
    } else if (method === 'Runtime.consoleAPICalled' && params['type'] === 'error') {
      const args = Array.isArray(params['args']) ? (params['args'] as unknown[]) : [];
      const line = args.map((a) => str(dig(a, 'value')) || str(dig(a, 'description'))).join(' ');
      if (/react/i.test(line)) problems.push(`console.error: ${line.slice(0, 200)}`);
    } else if (method === 'Log.entryAdded') {
      if (
        dig(params, 'entry', 'level') === 'error' &&
        dig(params, 'entry', 'source') === 'network'
      ) {
        const text = str(dig(params, 'entry', 'text'));
        problems.push(`network error: ${text} ${str(dig(params, 'entry', 'url'))}`.slice(0, 200));
      }
    }
  });
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1400,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: bridgeSource(scenario) });
  await cdp.send('Page.navigate', {
    url: `http://127.0.0.1:${String(port)}/${scenario.entry}/index.html`,
  });

  const evaluate = async (expression: string): Promise<unknown> =>
    dig(
      await cdp.send('Runtime.evaluate', { expression, returnByValue: true }),
      'result',
      'result',
      'value',
    );
  const pageText = async (): Promise<string> =>
    str(
      await evaluate(
        `document.querySelector(${JSON.stringify(scenario.within ?? '#root')})?.innerText ?? ''`,
      ),
    );
  const missing = (body: string): string[] => scenario.landmarks.filter((l) => !body.includes(l));
  let body = '';
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    body = await pageText();
    if (body.trim() !== '' && missing(body).length === 0) break;
  }
  for (const m of missing(body)) problems.push(`landmark missing: "${m}"`);
  if (scenario.click !== undefined) {
    await sleep(800); // let the first capability load settle; the screen remounts once when it lands
    const clicked = await evaluate(
      `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(scenario.click)}); b?.click(); return b !== undefined; })()`,
    );
    if (clicked !== true) problems.push(`no button "${scenario.click}" to click`);
    await sleep(Number(process.env['UI_SMOKE_CLICK_WAIT_MS'] ?? '600'));
  }
  await sleep(300); // let late errors surface
  body = await pageText();
  if (scenario.click === undefined) {
    for (const m of missing(body))
      if (!problems.some((x) => x.endsWith(`"${m}"`))) problems.push(`landmark missing: "${m}"`);
  }
  for (const m of scenario.afterClick ?? []) {
    if (!body.includes(m))
      problems.push(`after click, landmark missing: "${m}" in ${body.slice(0, 1200)}`);
  }
  const rootLength = await evaluate("document.getElementById('root')?.innerHTML.length ?? -1");
  if (typeof rootLength !== 'number' || rootLength <= 0) problems.push('#root is empty');
  mkdirSync(SHOTS, { recursive: true });
  const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const slug = scenario.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  writeFileSync(join(SHOTS, `${slug}.png`), Buffer.from(str(dig(png, 'result', 'data')), 'base64'));
  cdp.close();
  await fetch(`http://127.0.0.1:${String(debugPort)}/json/close/${target.id}`).catch(
    () => undefined,
  );
  return { name: scenario.name, ok: problems.length === 0, ms: Date.now() - started, problems };
}

async function main(): Promise<number> {
  const chrome = findChrome();
  if (chrome === undefined) {
    const message =
      'ui-smoke: Chrome not found. Install Google Chrome or Chromium, or set CHROME_PATH.';
    if (process.env['UI_SMOKE_SKIP_NO_CHROME'] === '1') {
      console.warn(`${message} Skipped (UI_SMOKE_SKIP_NO_CHROME=1).`);
      return 0;
    }
    console.error(message);
    return 1;
  }
  for (const entry of ['workspace', 'issue-panel', 'macro', 'admin']) {
    if (!existsSync(join(STATIC_ROOT, entry, 'index.html'))) {
      console.error(
        `ui-smoke: apps/forge/static/${entry} is not built. Run: pnpm turbo run build --filter=@procedureos/web`,
      );
      return 1;
    }
  }

  const { server, port } = await startServer();
  const profile = mkdtempSync(join(tmpdir(), 'pos-ui-smoke-'));
  const debugPort = 9300 + Math.floor(Math.random() * 500);
  const proc: ChildProcess = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      `--remote-debugging-port=${String(debugPort)}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const results: Result[] = [];
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      try {
        ready = (await fetch(`http://127.0.0.1:${String(debugPort)}/json/version`)).ok;
      } catch {
        await sleep(250);
      }
    }
    if (!ready) throw new Error('Chrome did not open its DevTools port');
    const only = process.env['UI_SMOKE_ONLY'];
    for (const scenario of SCENARIOS) {
      if (only !== undefined && !scenario.name.includes(only)) continue;
      results.push(await runScenario(port, debugPort, scenario));
    }
  } finally {
    const exited = new Promise<void>((resolve) =>
      proc.once('exit', () => {
        resolve();
      }),
    );
    proc.kill();
    await Promise.race([exited, sleep(3000)]);
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp profile left behind is harmless
    }
  }

  const width = Math.max(...results.map((r) => r.name.length));
  console.log('\nUI smoke (production bundles in headless Chrome)');
  for (const r of results) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}  ${String(r.ms).padStart(5)} ms`,
    );
    for (const p of r.problems) console.log(`          - ${p}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n${String(results.length - failed)}/${String(results.length)} passed. Screenshots: ${SHOTS}`,
  );
  return failed === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
