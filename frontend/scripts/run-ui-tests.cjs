/* Runs the browser (UI) tests against a fixture web build. No real account, database or email is used:
 * the build points at fixture hosts and every test intercepts that traffic.
 *
 *   npm run test:ui                 build, serve and run all UI tests
 *   npm run test:ui -- --skip-build  reuse the previous build
 *
 * Needs Google Chrome (default) or Playwright's Chromium with PW_CHANNEL set empty. */
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, '.validation-ui-build');
const port = process.env.UI_TEST_PORT || '8096';
const preview = `http://127.0.0.1:${port}`;
const skipBuild = process.argv.includes('--skip-build');

const TESTS = [
  'test-viva-fixes-browser.cjs',
  'test-auth-callback-browser.cjs',
  'test-registration-approval-browser.cjs',
  'test-project-actions-browser.cjs',
  'test-project-status-layout.cjs',
  'test-dashboard-panel-overlap.cjs',
  'test-role-notifications-browser.cjs',
];

const fixtureEnv = {
  ...process.env,
  EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-anon-key',
  EXPO_PUBLIC_API_URL: 'https://api.fixture.invalid',
  CI: '1',
};

function waitForServer(url, tries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = n => http.get(url, res => { res.resume(); resolve(); })
      .on('error', () => (n <= 0 ? reject(new Error(`Preview did not start at ${url}`)) : setTimeout(() => attempt(n - 1), 500)));
    attempt(tries);
  });
}

(async () => {
  if (!skipBuild || !fs.existsSync(path.join(outDir, 'index.html'))) {
    console.log('Building the fixture web app (takes a few minutes)...');
    const expoCli = require.resolve('expo/bin/cli', { paths: [root] });
    const build = spawnSync(process.execPath, [expoCli, 'export', '-p', 'web', '--output-dir', outDir], { cwd: root, env: fixtureEnv, stdio: 'inherit' });
    if (build.status !== 0) process.exit(build.status || 1);
  }
  const serveBin = require.resolve('serve/build/main.js', { paths: [root] });
  const server = spawn(process.execPath, [serveBin, '-s', outDir, '-l', port, '--no-clipboard'], { cwd: root, stdio: 'ignore' });
  const results = [];
  try {
    await waitForServer(preview);
    for (const file of TESTS) {
      console.log(`\n▶ ${file}`);
      const run = spawnSync(process.execPath, [path.join(__dirname, file)], {
        cwd: __dirname, env: { ...process.env, UI_AUDIT_URL: preview }, stdio: 'inherit', timeout: 300000,
      });
      results.push({ file, ok: run.status === 0 });
    }
  } finally {
    server.kill();
  }
  const failed = results.filter(row => !row.ok);
  console.log('\nUI test files:');
  for (const row of results) console.log(`  ${row.ok ? 'PASS' : 'FAIL'}  ${row.file}`);
  console.log(`\n${results.length - failed.length} of ${results.length} UI test files passed`);
  process.exit(failed.length ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
