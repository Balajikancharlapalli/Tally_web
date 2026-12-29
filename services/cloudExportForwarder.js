import { loadCloudSession, saveCloudSession } from './cloudSessionStore.js';

let activeRefreshPromise = null;

export async function forwardPendingExports({
  pool,
  fetchImpl = globalThis.fetch,
  cloudApiBaseUrl = process.env.FSS_CLOUD_API_URL || 'https://fssconnector.friendssoftwaresolutions.in',
  sessionFilePath = null,
  accessToken = process.env.FSS_CLOUD_ACCESS_TOKEN || '',
  refreshToken = process.env.FSS_CLOUD_REFRESH_TOKEN || '',
  onTokensRotated = null,
  companyId = null,
  integrationId = null,
  limit = 50,
  timeoutMs = 15000
} = {}) {
  if (!pool) throw new Error('Database pool is required.');
  if (sessionFilePath && !accessToken && !refreshToken) {
    const stored = loadCloudSession(sessionFilePath);
    if (stored) {
      accessToken = stored.accessToken;
      refreshToken = stored.refreshToken;
    }
  }
  if (!accessToken && !refreshToken) throw new Error('Cloud API access token or refresh token is required.');

  let currentAccessToken = accessToken;
  let currentRefreshToken = refreshToken;
  const persistRotated = async (tokens) => {
    if (sessionFilePath) {
      saveCloudSession(sessionFilePath, tokens);
    }
    if (typeof onTokensRotated === 'function') {
      await onTokensRotated(tokens);
    }
  };

  const where = ["status = 'PENDING'"];
  const params = [];
  if (companyId !== null && companyId !== undefined) {
    where.push('company_id = ?');
    params.push(Number(companyId));
  }
  if (integrationId) {
    where.push('integration_id = ?');
    params.push(String(integrationId));
  }
  params.push(Math.max(1, Number(limit || 50)));

  const [rows] = await pool.query(
    `SELECT id, company_id, integration_id, record_type, payload_json
     FROM export_queue
     WHERE ${where.join(' AND ')}
     ORDER BY id ASC
     LIMIT ?`,
    params
  );

  const baseUrl = String(cloudApiBaseUrl).replace(/\/+$/, '');
  let forwardedCount = 0;
  let failedCount = 0;

  for (const row of Array.isArray(rows) ? rows : []) {
    const payload = typeof row.payload_json === 'string'
      ? JSON.parse(row.payload_json)
      : row.payload_json;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const sendQueue = async (token) => fetchImpl(`${baseUrl}/v1/sync/queue`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          companyId: row.company_id,
          integrationId: row.integration_id,
          recordType: row.record_type,
          payload
        }),
        signal: controller.signal
      });

      let resp = await sendQueue(currentAccessToken);
      if (resp.status === 401 && currentRefreshToken) {
        if (!activeRefreshPromise) {
          activeRefreshPromise = (async () => {
            const refreshResp = await fetchImpl(`${baseUrl}/v1/auth/refresh`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ refreshToken: currentRefreshToken }),
              signal: controller.signal
            });
            if (!refreshResp.ok) return null;
            const rotated = await refreshResp.json();
            if (!rotated?.accessToken) return null;
            currentAccessToken = rotated.accessToken;
            if (rotated.refreshToken) currentRefreshToken = rotated.refreshToken;
            await persistRotated({ accessToken: currentAccessToken, refreshToken: currentRefreshToken });
            return currentAccessToken;
          })().finally(() => {
            activeRefreshPromise = null;
          });
        }
        const renewed = await activeRefreshPromise;
        if (renewed) {
          resp = await sendQueue(renewed);
        }
      }

      if (resp.ok) {
        await pool.query(
          `UPDATE export_queue SET status = 'EXPORTED', error_code = NULL, error_message = NULL WHERE id = ?`,
          [row.id]
        );
        forwardedCount += 1;
      } else {
        await pool.query(
          `UPDATE export_queue SET retry_count = retry_count + 1, error_code = ?, error_message = ? WHERE id = ?`,
          [`HTTP_${resp.status}`, `Cloud API returned HTTP ${resp.status}`, row.id]
        );
        failedCount += 1;
      }
    } catch (err) {
      await pool.query(
        `UPDATE export_queue SET retry_count = retry_count + 1, error_code = ?, error_message = ? WHERE id = ?`,
        [err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR', err?.message || 'Forwarding failed', row.id]
      );
      failedCount += 1;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    selectedCount: Array.isArray(rows) ? rows.length : 0,
    forwardedCount,
    failedCount
  };
}
