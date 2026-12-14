const { Client } = require('pg');
const fs = require('fs');

function vars(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.includes('=') || line.trim().startsWith('#')) continue;
    const i = line.indexOf('=');
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

const pw = vars('.dev.vars').PASSWORD;
console.log('.dev.vars PASSWORD:', pw === undefined ? 'MISSING' : 'length ' + pw.length + ', only letters/digits: ' + /^[A-Za-z0-9]+$/.test(pw));

(async () => {
  if (!pw) return;
  const c = new Client({
    host: 'ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech',
    user: 'step06_connector',
    password: pw,
    database: 'neondb',
    ssl: true
  });
  try {
    await c.connect();
    console.log('.dev.vars login: OK');
    await c.end();
  } catch (e) {
    console.log('.dev.vars login FAILED, code', e.code);
  }
})();