require('dotenv').config();
const path = require('path');
const { pool } = require('../src/config/db');
const { importOfficialTariffWorkbook } = require('../src/services/tariffImport.service');

(async () => {
  const xlsxPath = process.argv[2] || '/Users/aime/Downloads/DOCS/NEW TARIFF.xlsx';
  try {
    const res = await importOfficialTariffWorkbook({ xlsxPath, actorId: null });
    console.log('Official tariff import completed:', JSON.stringify(res, null, 2));
  } catch (err) {
    console.error('Tariff import failed:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
