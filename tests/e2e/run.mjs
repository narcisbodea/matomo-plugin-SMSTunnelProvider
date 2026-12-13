// End-to-end test: a fresh Matomo in Docker, the plugin installed and activated with Matomo's
// console, then Mobile Messaging driven through Matomo's own HTTP API, with a local stand-in for the
// SMSTunnel API (tests/mock-api/server.mjs). Nothing leaves this machine and no text is sent.
//
// @author NARBOWEB SRL <support@smstunnel.io>
//
//   node tests/e2e/run.mjs [--image matomo:6.0.0] [--keep]
//
// --keep leaves the containers running (Matomo on http://127.0.0.1:18931, the login is printed).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const composeFile = path.join(here, '..', 'docker', 'docker-compose.yml');
const argv = process.argv.slice(2);
const option = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const image = option('--image', 'matomo:latest');
const keep = argv.includes('--keep');

const MATOMO = 'http://127.0.0.1:18931';
const MOCK = 'http://127.0.0.1:18932';
const KEY = 'sk_' + 'test_' + 'FakeKeyForLocalTests0000000001';
const WRONG_KEY = 'sk_' + 'test_' + 'WrongKey0000000000000000000000';
const NUMBER = '+14155550123';

const env = { ...process.env, MATOMO_IMAGE: image, MSYS_NO_PATHCONV: '1' };
const compose = (...args) => execFileSync('docker', ['compose', '-p', 'smst-matomo', '-f', composeFile, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const inMatomo = (script) => compose('exec', '-T', 'matomo', 'sh', '-c', script);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `\n       ${detail}`}`);
}

let token = '';
async function api(method, params = {}) {
  const body = new URLSearchParams({ module: 'API', format: 'json', method, token_auth: token });
  for (const [name, value] of Object.entries(params)) body.append(name, value);
  const response = await fetch(`${MATOMO}/index.php`, { method: 'POST', body });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { result: 'error', message: `not JSON: ${text.slice(0, 300)}` };
  }
}
const mock = async (route, body) => (await fetch(`${MOCK}${route}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })).json();
const requests = async () => (await mock('/__requests')).requests;
const sends = async () => (await requests()).filter((r) => r.path === '/api/v1/sms/send');

async function main() {
  console.log(`# ${image}`);
  compose('down', '-v', '--remove-orphans');
  compose('up', '-d');

  // The image unpacks Matomo into /var/www/html on first start.
  for (let i = 0; i < 60; i += 1) {
    try {
      inMatomo('test -f /var/www/html/console && test -f /var/www/html/vendor/autoload.php');
      break;
    } catch {
      await sleep(2000);
    }
  }

  // The plugin as a release holds it (plugin.json "archive.exclude": no tests).
  inMatomo(
    'cp /e2e/config.ini.php /var/www/html/config/config.ini.php && mkdir -p /var/www/html/plugins/SMSTunnelProvider && cd /plugin-src && ' +
      'cp -r plugin.json SMSTunnelProvider.php SMSProvider lang LICENSE README.md CHANGELOG.md /var/www/html/plugins/SMSTunnelProvider/ && ' +
      'chown -R www-data:www-data /var/www/html/config/config.ini.php /var/www/html/plugins/SMSTunnelProvider',
  );
  const installed = JSON.parse(inMatomo('cd /var/www/html && su -s /bin/sh www-data -c "php /e2e/install.php"').trim().split('\n').pop());
  token = installed.token;
  // The tracking columns the web installer adds in its "tables" step: Matomo's own updater adds them.
  inMatomo('cd /var/www/html && su -s /bin/sh www-data -c "php console core:update --yes" > /dev/null 2>&1');
  console.log(`# Matomo ${installed.version}, PHP ${installed.php}`);

  const activation = inMatomo('cd /var/www/html && su -s /bin/sh www-data -c "php console plugin:activate SMSTunnelProvider && php console plugin:list"');
  check('console plugin:activate SMSTunnelProvider', /Activated plugin SMSTunnelProvider/.test(activation));
  check('plugin:list shows it activated, next to MobileMessaging', /SMSTunnelProvider\s*\|[^|]*\|\s*Activated/.test(activation) && /MobileMessaging\s*\|[^|]*\|\s*Activated/.test(activation));

  for (let i = 0; i < 30; i += 1) {
    const version = await api('API.getMatomoVersion').catch(() => null);
    if (version && version.value) break;
    await sleep(1000);
  }
  await mock('/__reset', {});

  // 1. A wrong key is refused when saving, and no text is sent.
  let answer = await api('MobileMessaging.setSMSAPICredential', { provider: 'SMSTunnel', 'credentials[apiKey]': WRONG_KEY });
  let seen = await requests();
  check('a wrong key is refused when saving', answer.result === 'error' && /did not accept this API key/.test(answer.message), JSON.stringify(answer));
  check('  ...checked with one GET /api/v1/account/usage, no text', seen.length === 1 && seen[0].method === 'GET' && seen[0].path === '/api/v1/account/usage' && seen[0].status === 401, JSON.stringify(seen));

  // 2. The right key is saved.
  await mock('/__reset', {});
  answer = await api('MobileMessaging.setSMSAPICredential', { provider: 'SMSTunnel', 'credentials[apiKey]': KEY });
  seen = await requests();
  check('the key is saved', answer.result === 'success', JSON.stringify(answer));
  check('  ...checked with X-API-Key on GET /api/v1/account/usage', seen.length === 1 && seen[0].apiKey === KEY && seen[0].status === 200, JSON.stringify(seen));
  answer = await api('MobileMessaging.getSMSProvider');
  check('Mobile Messaging uses the provider "SMSTunnel"', answer.value === 'SMSTunnel', JSON.stringify(answer));

  // 3. The line Matomo shows where other providers show credits.
  answer = await api('MobileMessaging.getCreditLeft');
  check('getCreditLeft is a sentence with what is left today', answer.value === 'No credits needed: texts go out from your own phone and number. Left today on your SMSTunnel plan: 25.', JSON.stringify(answer));

  // 4. Adding a phone number makes Matomo send its verification text.
  await mock('/__reset', {});
  answer = await api('MobileMessaging.addPhoneNumber', { phoneNumber: '+1 415 555-0123' });
  let texts = await sends();
  check('adding a phone number succeeds', answer.result === 'success', JSON.stringify(answer));
  check('  ...with exactly one POST /api/v1/sms/send', texts.length === 1 && texts[0].method === 'POST' && texts[0].status === 200, JSON.stringify(texts));
  const first = texts[0] ?? { body: {} };
  check('  ...X-API-Key and Content-Type: application/json', first.apiKey === KEY && /^application\/json/.test(first.contentType ?? ''), `${first.apiKey} ${first.contentType}`);
  check('  ...body is exactly { to, message }', JSON.stringify(Object.keys(first.body ?? {}).sort()) === '["message","to"]' && first.body.to === NUMBER, first.raw);
  const code = /Code is (\w+)/.exec(first.body?.message ?? '')?.[1] ?? '';
  check('  ...message is Matomo\'s verification text', code.length === 6, first.body?.message);
  console.log(`#   text: ${JSON.stringify(first.body?.message)}`);

  answer = await api('MobileMessaging.validatePhoneNumber', { phoneNumber: NUMBER, verificationCode: code });
  check('the code from the text verifies the number', answer.value === true, JSON.stringify(answer));

  // 5. An SMS report, sent now with Matomo's scheduled reports.
  await mock('/__reset', {});
  await api('SitesManager.updateSite', { idSite: '1', siteName: 'Café Zürich ăîșț' });
  answer = await api('ScheduledReports.addReport', {
    idSite: '1',
    description: 'SMS report',
    period: 'day',
    hour: '0',
    reportType: 'mobile',
    reportFormat: 'sms',
    'reports[]': 'MultiSites_getAll',
    'parameters[phoneNumbers][]': NUMBER,
  });
  const idReport = answer.value;
  check('an SMS report is created', Number.isInteger(idReport), JSON.stringify(answer));
  answer = await api('ScheduledReports.sendReport', { idReport: String(idReport), force: '1' });
  texts = await sends();
  check('sending the report makes exactly one request', texts.length === 1 && texts[0].status === 200, `${JSON.stringify(answer)} ${JSON.stringify(texts)}`);
  check('  ...to the verified number, with the report text in UTF-8', texts[0]?.body?.to === NUMBER && /Café Zürich ăîșț/.test(texts[0]?.body?.message ?? ''), texts[0]?.raw);
  console.log(`#   text: ${JSON.stringify(texts[0]?.body?.message)}`);

  // 6. A refused number: the API's own words reach the Matomo user.
  await mock('/__reset', {});
  answer = await api('MobileMessaging.addPhoneNumber', { phoneNumber: '+12345' });
  texts = await sends();
  check('a refused number shows the reason', answer.result === 'error' && /SMSTunnel refused the text: Phone number must contain/.test(answer.message), JSON.stringify(answer));
  check('  ...after one request', texts.length === 1 && texts[0].status === 400, JSON.stringify(texts));

  // 7. A server error: one request, no second try.
  await mock('/__reset', {});
  await mock('/__control', { mode: 'error500' });
  answer = await api('MobileMessaging.addPhoneNumber', { phoneNumber: '+14155550124' });
  await sleep(1500);
  texts = await sends();
  check('a 500 is reported', answer.result === 'error' && /HTTP 500/.test(answer.message) && /not sent again/.test(answer.message), JSON.stringify(answer));
  check('  ...and the text is not sent again (one request)', texts.length === 1, `${texts.length} requests`);

  // 8. A key that may not send.
  await mock('/__reset', {});
  await mock('/__control', { mode: 'forbidden' });
  answer = await api('MobileMessaging.addPhoneNumber', { phoneNumber: '+14155550125' });
  check('a key without the right to send is named', answer.result === 'error' && /not allowed to send texts/.test(answer.message), JSON.stringify(answer));
  answer = await api('MobileMessaging.getCreditLeft');
  check('  ...and getCreditLeft falls back to the fixed sentence', answer.value === 'No credits needed: texts go out from your own phone and number.', JSON.stringify(answer));

  // 9. No answer: Matomo gives up after the timeout, one request, no second try.
  await mock('/__reset', {});
  await mock('/__control', { mode: 'hang' });
  const started = Date.now();
  answer = await api('MobileMessaging.addPhoneNumber', { phoneNumber: '+14155550126' });
  const seconds = Math.round((Date.now() - started) / 1000);
  await sleep(3000);
  texts = await sends();
  check(`no answer ends after the timeout (${seconds} s)`, answer.result === 'error' && /could not be reached|did not answer in time/.test(answer.message) && seconds >= 14 && seconds <= 25, JSON.stringify(answer));
  check('  ...and the text is not sent again (one request)', texts.length === 1, `${texts.length} requests`);

  await mock('/__reset', {});
  answer = await api('MobileMessaging.getPhoneNumbers');
  check('only the verified number is kept', JSON.stringify(Object.keys(answer)) === JSON.stringify([NUMBER]), JSON.stringify(answer));

  if (keep) {
    console.log(`# kept running: ${MATOMO}  login ${installed.login} / ${installed.password}`);
  }
}

try {
  await main();
} catch (error) {
  failed += 1;
  console.log(`FAIL the run stopped: ${error.stderr || error.message}`);
} finally {
  if (!keep) {
    compose('down', '-v', '--remove-orphans');
    console.log('# containers and volumes removed');
  }
}
console.log(`# ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
