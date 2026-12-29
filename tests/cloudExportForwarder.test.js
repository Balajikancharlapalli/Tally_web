import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardPendingExports } from '../services/cloudExportForwarder.js';

function createMockPool(rows) {
  const updates = [];
  return {
    updates,
    async query(sql, params) {
      if (sql.trim().startsWith('SELECT')) {
        return [rows];
      }
      updates.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
  };
}

test('forwards pending MASTER and VOUCHER records and marks EXPORTED on 201', async () => {
  const pool = createMockPool([
    { id: 1, company_id: 1, integration_id: 'ledger-12', record_type: 'MASTER', payload_json: JSON.stringify({ name: 'WEB_AUTO_TEST_01' }) },
    { id: 2, company_id: 1, integration_id: 'vch-1', record_type: 'VOUCHER', payload_json: { voucherType: 'Payment' } }
  ]);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return { ok: true, status: 201 };
  };

  const res = await forwardPendingExports({
    pool,
    fetchImpl,
    cloudApiBaseUrl: 'https://example.test',
    accessToken: 'test-token'
  });

  assert.deepEqual(res, { selectedCount: 2, forwardedCount: 2, failedCount: 0 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://example.test/v1/sync/queue');
  assert.equal(calls[0].body.integrationId, 'ledger-12');
  assert.equal(calls[0].body.recordType, 'MASTER');
  assert.equal(pool.updates.length, 2);
  assert.match(pool.updates[0].sql, /status = 'EXPORTED'/);
});

test('retains failed records for retry on API rejection or timeout', async () => {
  const pool = createMockPool([
    { id: 1, company_id: 1, integration_id: 'ledger-12', record_type: 'MASTER', payload_json: '{}' },
    { id: 2, company_id: 1, integration_id: 'vch-1', record_type: 'VOUCHER', payload_json: '{}' }
  ]);
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    if (n === 1) return { ok: false, status: 503 };
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  };

  const res = await forwardPendingExports({
    pool,
    fetchImpl,
    cloudApiBaseUrl: 'https://example.test',
    accessToken: 'test-token'
  });

  assert.deepEqual(res, { selectedCount: 2, forwardedCount: 0, failedCount: 2 });
  assert.equal(pool.updates[0].params[0], 'HTTP_503');
  assert.equal(pool.updates[1].params[0], 'TIMEOUT');
});

test('refreshes expired access token on 401 and retries once', async () => {
  const pool = createMockPool([
    { id: 1, company_id: 1, integration_id: 'ledger-12', record_type: 'MASTER', payload_json: '{}' }
  ]);
  const rotatedTokens = [];
  let attempt = 0;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/v1/auth/refresh')) {
      return { ok: true, status: 200, async json() { return { accessToken: 'new-access', refreshToken: 'new-refresh' }; } };
    }
    attempt += 1;
    if (attempt === 1) return { ok: false, status: 401 };
    assert.equal(init.headers.Authorization, 'Bearer new-access');
    return { ok: true, status: 201 };
  };

  const res = await forwardPendingExports({
    pool,
    fetchImpl,
    cloudApiBaseUrl: 'https://example.test',
    accessToken: 'expired-access',
    refreshToken: 'old-refresh',
    onTokensRotated: (t) => rotatedTokens.push(t)
  });

  assert.deepEqual(res, { selectedCount: 1, forwardedCount: 1, failedCount: 0 });
  assert.equal(rotatedTokens.length, 1);
  assert.equal(rotatedTokens[0].refreshToken, 'new-refresh');
});
