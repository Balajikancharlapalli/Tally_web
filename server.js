require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'Tally_test',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'tally_db',
  waitForConnections: true,
  connectionLimit: 10
});

async function getDefaultCompanyId(conn = pool) {
  const [rows] = await conn.query('SELECT id FROM tally_companies ORDER BY id LIMIT 1');
  if (rows.length > 0) return rows[0].id;
  const [res] = await conn.query(
    `INSERT INTO tally_companies (company_guid, company_name, tally_version, last_alter_id, created_at, updated_at)
     VALUES (?, 'Default Company', 'TallyPrime', 0, NOW(3), NOW(3))`,
    [crypto.randomUUID()]
  );
  return res.insertId;
}

// Health & DB check
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: process.env.DB_NAME || 'tally_db' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// Get all account groups
app.get('/api/groups', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM account_groups ORDER BY nature, name');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all ledgers with calculated current balance
app.get('/api/ledgers', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        l.*,
        COALESCE(g.name, l.parent_group) AS group_name,
        g.nature AS group_nature,
        COALESCE(SUM(CASE WHEN ve.is_deemed_positive = 1 THEN ve.amount ELSE 0 END), 0) AS total_dr,
        COALESCE(SUM(CASE WHEN ve.is_deemed_positive = 0 THEN ve.amount ELSE 0 END), 0) AS total_cr
      FROM ledgers l
      LEFT JOIN account_groups g ON l.parent_group = g.name
      LEFT JOIN voucher_entries ve ON l.name = ve.ledger_name
      GROUP BY l.id
      ORDER BY l.name
    `);

    const ledgers = rows.map((row) => {
      const openSigned = Number(row.opening_balance) || 0;
      const netSigned = openSigned + Number(row.total_dr) - Number(row.total_cr);
      return {
        ...row,
        opening_balance: Math.abs(openSigned).toFixed(2),
        opening_type: openSigned >= 0 ? 'Dr' : 'Cr',
        current_balance: Math.abs(netSigned).toFixed(2),
        current_type: netSigned >= 0 ? 'Dr' : 'Cr'
      };
    });

    res.json(ledgers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new ledger
app.post('/api/ledgers', async (req, res) => {
  const { name, group_id, opening_balance, opening_type, gstin, phone, email } = req.body;
  if (!name || !group_id) {
    return res.status(400).json({ error: 'Ledger name and account group are required.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [grpRows] = await conn.query('SELECT name FROM account_groups WHERE id = ?', [group_id]);
    if (grpRows.length === 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Invalid account group.' });
    }
    const parentGroup = grpRows[0].name;
    const companyId = await getDefaultCompanyId(conn);
    const absOpen = Math.abs(Number(opening_balance) || 0);
    const signedOpen = opening_type === 'Cr' ? -absOpen : absOpen;
    const tallyGuid = crypto.randomUUID();

    const [result] = await conn.query(
      `INSERT INTO ledgers (company_id, tally_guid, name, parent_group, opening_balance, closing_balance, gstin, email, phone, alter_id, source_system, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'tally-web', NOW(3), NOW(3))`,
      [
        companyId,
        tallyGuid,
        name.trim(),
        parentGroup,
        signedOpen,
        signedOpen,
        gstin || null,
        email || null,
        phone || null
      ]
    );

    const ledgerId = result.insertId;
    const integrationId = `ledger-${ledgerId}`;
    const masterPayload = {
      guid: tallyGuid,
      integrationId,
      companyId,
      name: name.trim(),
      parent: parentGroup,
      openingBalance: signedOpen,
      openingType: opening_type === 'Cr' ? 'Cr' : 'Dr',
      gstin: gstin || null,
      email: email || null,
      phone: phone || null
    };

    await conn.query(
      `INSERT INTO export_queue (company_id, integration_id, record_type, payload_json, status)
       VALUES (?, ?, 'MASTER', ?, 'PENDING')
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), status = 'PENDING', error_code = NULL, error_message = NULL`,
      [companyId, integrationId, JSON.stringify(masterPayload)]
    );

    await conn.commit();
    res.status(201).json({ id: ledgerId, integrationId, message: 'Ledger created successfully.' });
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'A ledger with this name already exists.' });
    }
    res.status(500).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// Delete a ledger
app.delete('/api/ledgers/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM ledgers WHERE id = ?', [req.params.id]);
    res.json({ message: 'Ledger deleted.' });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2') {
      return res.status(400).json({ error: 'Cannot delete ledger because it is used in existing vouchers.' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Get all vouchers with their entries
app.get('/api/vouchers', async (req, res) => {
  try {
    const [vouchers] = await pool.query(
      'SELECT *, voucher_number AS voucher_no FROM vouchers ORDER BY voucher_date DESC, id DESC'
    );
    const [entries] = await pool.query(`
      SELECT ve.*,
        CASE WHEN ve.is_deemed_positive = 1 THEN 'Dr' ELSE 'Cr' END AS entry_type
      FROM voucher_entries ve
      ORDER BY ve.id
    `);

    const entriesByVoucher = {};
    for (const entry of entries) {
      if (!entriesByVoucher[entry.voucher_id]) entriesByVoucher[entry.voucher_id] = [];
      entriesByVoucher[entry.voucher_id].push(entry);
    }

    const result = vouchers.map((v) => ({
      ...v,
      entries: entriesByVoucher[v.id] || []
    }));

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new voucher (double-entry validated)
app.post('/api/vouchers', async (req, res) => {
  const { voucher_no, voucher_type, voucher_date, narration, entries } = req.body;

  if (!voucher_no || !voucher_type || !voucher_date || !Array.isArray(entries) || entries.length < 2) {
    return res.status(400).json({ error: 'Voucher number, type, date, and at least 2 entries (Dr & Cr) are required.' });
  }

  let totalDr = 0;
  let totalCr = 0;
  for (const e of entries) {
    const amt = Number(e.amount);
    if (!e.ledger_id || isNaN(amt) || amt <= 0) {
      return res.status(400).json({ error: 'Each entry must have a valid ledger and positive amount.' });
    }
    if (e.entry_type === 'Dr') totalDr += amt;
    else if (e.entry_type === 'Cr') totalCr += amt;
    else return res.status(400).json({ error: 'Entry type must be Dr or Cr.' });
  }

  if (Math.abs(totalDr - totalCr) > 0.01) {
    return res.status(400).json({
      error: `Total Debit (${totalDr.toFixed(2)}) must equal Total Credit (${totalCr.toFixed(2)}).`
    });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const companyId = await getDefaultCompanyId(conn);
    const ledgerIds = entries.map((e) => e.ledger_id);
    const [ledgerRows] = await conn.query('SELECT id, name FROM ledgers WHERE company_id = ? AND id IN (?)', [companyId, ledgerIds]);
    const ledgerMap = Object.fromEntries(ledgerRows.map((l) => [String(l.id), l.name]));

    for (const e of entries) {
      if (!ledgerMap[String(e.ledger_id)]) {
        await conn.rollback();
        return res.status(400).json({ error: 'One or more selected ledgers do not exist.' });
      }
    }

    const partyLedgerName = ledgerMap[String(entries[0].ledger_id)];
    const voucherGuid = crypto.randomUUID();
    const [vResult] = await conn.query(
      `INSERT INTO vouchers (company_id, tally_guid, alter_id, voucher_number, voucher_type, voucher_date, party_ledger_name, narration, total_amount, is_cancelled, is_optional, source_system, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, 0, 0, 'tally-web', NOW(3), NOW(3))`,
      [companyId, voucherGuid, voucher_no.trim(), voucher_type, voucher_date, partyLedgerName, narration || null, totalDr.toFixed(2)]
    );

    const voucherId = vResult.insertId;
    const queuedEntries = [];
    for (const e of entries) {
      const ledgerName = ledgerMap[String(e.ledger_id)];
      const isDeemedPositive = e.entry_type === 'Dr' ? 1 : 0;
      const amtStr = Number(e.amount).toFixed(2);
      await conn.query(
        `INSERT INTO voucher_entries (voucher_id, ledger_name, is_deemed_positive, amount)
         VALUES (?, ?, ?, ?)`,
        [voucherId, ledgerName, isDeemedPositive, amtStr]
      );
      queuedEntries.push({
        ledgerName,
        entryType: e.entry_type,
        isDeemedPositive,
        amount: Number(amtStr)
      });
    }

    const integrationId = `voucher-${voucherId}`;
    const voucherPayload = {
      guid: voucherGuid,
      integrationId,
      companyId,
      voucherNumber: voucher_no.trim(),
      voucherType: voucher_type,
      date: voucher_date,
      partyName: partyLedgerName,
      narration: narration || null,
      amount: Number(totalDr.toFixed(2)),
      entries: queuedEntries
    };

    await conn.query(
      `INSERT INTO export_queue (company_id, integration_id, record_type, payload_json, status)
       VALUES (?, ?, 'VOUCHER', ?, 'PENDING')
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), status = 'PENDING', error_code = NULL, error_message = NULL`,
      [companyId, integrationId, JSON.stringify(voucherPayload)]
    );

    await conn.commit();
    res.status(201).json({ id: voucherId, integrationId, message: 'Voucher saved successfully.' });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Voucher number already exists.' });
    }
    res.status(500).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// Delete a voucher
app.delete('/api/vouchers/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM vouchers WHERE id = ?', [req.params.id]);
    res.json({ message: 'Voucher deleted.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dashboard summary
app.get('/api/summary', async (req, res) => {
  try {
    const [[{ ledgerCount }]] = await pool.query('SELECT COUNT(*) AS ledgerCount FROM ledgers');
    const [[{ voucherCount }]] = await pool.query('SELECT COUNT(*) AS voucherCount FROM vouchers');
    const [[{ totalVolume }]] = await pool.query('SELECT COALESCE(SUM(total_amount), 0) AS totalVolume FROM vouchers');
    res.json({ ledgerCount, voucherCount, totalVolume: Number(totalVolume).toFixed(2) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Tally Web server running at http://localhost:${PORT}`);
});
