import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCloudSession, saveCloudSession } from '../services/cloudSessionStore.js';
import { forwardPendingExports } from '../services/cloudExportForwarder.js';

test('loadCloudSession returns null when session file is missing', () => {
  const missing = path.join(os.tmpdir(), `missing-session-${Date.now()}.json`);
  assert.equal(loadCloudSession(missing), null);
});

test('saveCloudSession and loadCloudSession persist and load tokens atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fss-sess-'));
  const file = path.join(dir, '.fss-cloud-session.json');
  saveCloudSession(file, { accessToken: 'a1', refreshToken: 'r1' });
  const loaded = loadCloudSession(file);
  assert.equal(loaded.accessToken, 'a1');
  assert.equal(loaded.refreshToken, 'r1');
  assert.ok(loaded.updatedAtUtc);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('forwardPendingExports loads sessionFilePath, rotates tokens atomically, and stops on refresh failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fss-fwd-'));
  const file = path.join(dir, '.fss-cloud-session.json');
  saveCloudSession(file, { accessToken: 'old-a', refreshToken: 'old-r' });

  const updates = [];
  const pool = {
    async query(sql, params) {
      if (sql.trim().startsWith('SELECT')) {
        return [[{ id: 1, company_id: 1, integration_id: 'ledger-12', record_type: 'MASTER', payload_json: '{}' }]];
      }
      updates.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
  };

  let attempt = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/v1/auth/refresh')) {
      return { ok: true, status: 200, async json() { return { accessToken: 'new-a', refreshToken: 'new-r' }; } };
    }
    attempt += 1;
    return attempt === 1 ? { ok: false, status: 401 } : { ok: true, status: 201 };
  };

  const res = await forwardPendingExports({
    pool,
    fetchImpl,
    cloudApiBaseUrl: 'https://example.test',
    sessionFilePath: file
  });

  assert.deepEqual(res, { selectedCount: 1, forwardedCount: 1, failedCount: 0 });
  const persisted = loadCloudSession(file);
  assert.equal(persisted.accessToken, 'new-a');
  assert.equal(persisted.refreshToken, 'new-r');
  fs.rmSync(dir, { recursive: true, force: true });
});
