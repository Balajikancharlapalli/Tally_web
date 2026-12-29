require('dotenv').config();
const mysql = require('mysql2/promise');

async function initDB() {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;

  const conn = await mysql.createConnection({
    host: DB_HOST,
    port: Number(DB_PORT) || 3306,
    user: DB_USER,
    password: DB_PASSWORD || '',
    multipleStatements: true
  });

  console.log(`Connected to MySQL at ${DB_HOST}:${DB_PORT} as ${DB_USER}`);

  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  await conn.query(`USE \`${DB_NAME}\`;`);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS account_groups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL UNIQUE,
      nature ENUM('Assets', 'Liabilities', 'Income', 'Expenses') NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ledgers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(150) NOT NULL UNIQUE,
      group_id INT NOT NULL,
      opening_balance DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
      opening_type ENUM('Dr', 'Cr') NOT NULL DEFAULT 'Dr',
      gstin VARCHAR(30) DEFAULT NULL,
      phone VARCHAR(30) DEFAULT NULL,
      email VARCHAR(120) DEFAULT NULL,
      address TEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (group_id) REFERENCES account_groups(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS vouchers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      voucher_no VARCHAR(50) NOT NULL UNIQUE,
      voucher_type ENUM('Payment', 'Receipt', 'Contra', 'Journal', 'Sales', 'Purchase') NOT NULL,
      voucher_date DATE NOT NULL,
      narration TEXT DEFAULT NULL,
      total_amount DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS voucher_entries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      voucher_id INT NOT NULL,
      ledger_id INT NOT NULL,
      entry_type ENUM('Dr', 'Cr') NOT NULL,
      amount DECIMAL(15, 2) NOT NULL,
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id) ON DELETE CASCADE,
      FOREIGN KEY (ledger_id) REFERENCES ledgers(id) ON DELETE RESTRICT
    );
  `);

  const defaultGroups = [
    ['Cash-in-Hand', 'Assets'],
    ['Bank Accounts', 'Assets'],
    ['Sundry Debtors', 'Assets'],
    ['Fixed Assets', 'Assets'],
    ['Capital Account', 'Liabilities'],
    ['Sundry Creditors', 'Liabilities'],
    ['Loans (Liability)', 'Liabilities'],
    ['Duties & Taxes', 'Liabilities'],
    ['Sales Accounts', 'Income'],
    ['Direct Incomes', 'Income'],
    ['Indirect Incomes', 'Income'],
    ['Purchase Accounts', 'Expenses'],
    ['Direct Expenses', 'Expenses'],
    ['Indirect Expenses', 'Expenses']
  ];

  for (const [name, nature] of defaultGroups) {
    await conn.query(
      'INSERT IGNORE INTO account_groups (name, nature) VALUES (?, ?)',
      [name, nature]
    );
  }

  // Seed a default Cash ledger if none exist
  const [existingLedgers] = await conn.query('SELECT COUNT(*) AS cnt FROM ledgers');
  if (existingLedgers[0].cnt === 0) {
    const [cashGrp] = await conn.query("SELECT id FROM account_groups WHERE name = 'Cash-in-Hand'");
    const [bankGrp] = await conn.query("SELECT id FROM account_groups WHERE name = 'Bank Accounts'");
    const [salesGrp] = await conn.query("SELECT id FROM account_groups WHERE name = 'Sales Accounts'");
    const [purchaseGrp] = await conn.query("SELECT id FROM account_groups WHERE name = 'Purchase Accounts'");
    const [expGrp] = await conn.query("SELECT id FROM account_groups WHERE name = 'Indirect Expenses'");

    await conn.query(
      `INSERT INTO ledgers (name, group_id, opening_balance, opening_type) VALUES
        ('Cash', ?, 50000.00, 'Dr'),
        ('HDFC Bank', ?, 150000.00, 'Dr'),
        ('Sales A/c', ?, 0.00, 'Cr'),
        ('Purchase A/c', ?, 0.00, 'Dr'),
        ('Office Rent', ?, 0.00, 'Dr')`,
      [cashGrp[0].id, bankGrp[0].id, salesGrp[0].id, purchaseGrp[0].id, expGrp[0].id]
    );
  }

  console.log(`Database '${DB_NAME}' and tables initialized successfully.`);
  await conn.end();
}

initDB().catch((err) => {
  console.error('Database initialization failed:', err.message);
  process.exit(1);
});
