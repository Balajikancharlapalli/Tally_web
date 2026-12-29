import readline from 'node:readline';
import { DEFAULT_SESSION_PATH, saveCloudSession } from '../services/cloudSessionStore.js';

function prompt(question, mask = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (mask) {
      const origWrite = rl._writeToOutput;
      rl._writeToOutput = (str) => {
        if (str.includes(question)) origWrite.call(rl, str);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (mask) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

const baseUrl = (process.env.FSS_CLOUD_API_URL || 'https://fssconnector.friendssoftwaresolutions.in').replace(/\/+$/, '');
const email = await prompt('Platform Admin Email: ');
const password = await prompt('Platform Admin Password: ', true);

const resp = await fetch(`${baseUrl}/v1/onboarding/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ connectorId: email, password })
});

if (!resp.ok) {
  console.error(`Bootstrap login failed with HTTP ${resp.status}.`);
  process.exit(1);
}

const data = await resp.json();
if (!data?.token || !data?.refreshToken) {
  console.error('Login response did not include both token and refreshToken.');
  process.exit(1);
}

saveCloudSession(DEFAULT_SESSION_PATH, { accessToken: data.token, refreshToken: data.refreshToken });
console.log('Session bootstrapped successfully.');
