import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SESSION_PATH = path.resolve(process.cwd(), '.fss-cloud-session.json');

export function loadCloudSession(filePath = DEFAULT_SESSION_PATH) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || (!parsed.accessToken && !parsed.refreshToken)) return null;
  return {
    accessToken: parsed.accessToken || '',
    refreshToken: parsed.refreshToken || '',
    updatedAtUtc: parsed.updatedAtUtc || null
  };
}

export function saveCloudSession(filePath = DEFAULT_SESSION_PATH, { accessToken, refreshToken } = {}) {
  if (!accessToken || !refreshToken) {
    throw new Error('Both accessToken and refreshToken are required.');
  }
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify({
    accessToken,
    refreshToken,
    updatedAtUtc: new Date().toISOString()
  }, null, 2);
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(tmpPath, 0o600);
  }
  fs.renameSync(tmpPath, filePath);
}
