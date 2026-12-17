const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode } = require('../utils/money');

const LAB_SPECIALITIES = new Set([
  'Anatomical Pathology',
  'BIOCHEMISTRY',
  'Bacteriology',
  'Blood Transfusion',
  'Hematology',
  'Immuno-Serology',
  'Molecular',
  'Parasitology',
]);

function mapSpecialityToServiceType(speciality) {
  const s = String(speciality || '').trim();
  if (s === 'Consultation') return 'consultation';
  if (LAB_SPECIALITIES.has(s)) return 'lab';
  if (s.startsWith('Imaging')) return 'imaging';
  if (s === 'Nursing') return 'nursing';
  if (s === 'Hospitalization') return 'hospitalization';
  if (s === 'Administration') return 'other';
  return 'procedure';
}

function parseWorkbookViaPython(xlsxPath) {
  const pyScript = `
import json, sys, zipfile, xml.etree.ElementTree as ET
path = sys.argv[1]
ns = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
out = {'sheets': []}
with zipfile.ZipFile(path) as z:
    ss = []
    if 'xl/sharedStrings.xml' in z.namelist():
        root = ET.fromstring(z.read('xl/sharedStrings.xml'))
        for si in root.findall('.//m:si', ns):
            ss.append(''.join(t.text or '' for t in si.findall('.//m:t', ns)))
    wb = ET.fromstring(z.read('xl/workbook.xml'))
    sheet_names = [s.attrib.get('name') for s in wb.findall('.//m:sheet', ns)]
    for idx, name in enumerate(sheet_names, start=1):
        root = ET.fromstring(z.read(f'xl/worksheets/sheet{idx}.xml'))
        rows = []
        for r in root.findall('.//m:row', ns)[3:]:
            cells = {}
            for c in r.findall('m:c', ns):
                ref = ''.join(ch for ch in c.attrib.get('r','') if ch.isalpha())
                t = c.attrib.get('t')
                v = c.find('m:v', ns)
                val = v.text if v is not None else ''
                if t == 's' and val != '':
                    val = ss[int(val)]
                cells[ref] = val.strip() if isinstance(val, str) else val
            rhic = cells.get('A', '')
            if not rhic:
                continue
            rows.append({
                'rhic': rhic,
                'speciality': cells.get('B', ''),
                'ichi': cells.get('C', ''),
                'name': cells.get('D', ''),
                'p1': cells.get('E', ''),
                'p2': cells.get('F', ''),
                'p3': cells.get('G', ''),
            })
        out['sheets'].append({'index': idx, 'name': name, 'rows': rows})
print(json.dumps(out))
`;
  const raw = execFileSync('python3', ['-c', pyScript, xlsxPath], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(raw.toString('utf8'));
}

async function importOfficialTariffWorkbook({ xlsxPath, actorId = null, requestMeta = {} }) {
  if (!xlsxPath || !fs.existsSync(xlsxPath)) {
    throw new AppError(404, `Official tariff workbook not found at ${xlsxPath}`, 'TARIFF_WORKBOOK_NOT_FOUND');
  }

  const fileBytes = fs.readFileSync(xlsxPath);
  const fileSha256 = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const parsed = parseWorkbookViaPython(xlsxPath);

  const SHEET_TO_GROUP = {
    1: 1, // RAMA -> RAMA_MMI
    2: 2, // Private Insurances -> PRIVATE
    3: 3, // East Africa -> EAST_AFRICA
    4: 4, // Africans -> AFRICANS
    5: 5, // Rest of the World -> WORLD
  };

  return withTransaction(async (conn) => {
    const [[dbRow]] = await conn.execute('SELECT DATABASE() AS db');
    if (dbRow.db !== 'medlink_test') {
      throw new AppError(403, `Refusing tariff import on non-test database: ${dbRow.db}`, 'DB_ISOLATION_ERROR');
    }

    let servicesInserted = 0;
    let servicesUpdated = 0;
    let pricesUpserted = 0;
    let skippedRows = 0;

    // Collect unique services from sheets
    const serviceMap = new Map();
    const validPrices = [];

    for (const sheet of parsed.sheets) {
      const tariffGroupId = SHEET_TO_GROUP[sheet.index];
      if (!tariffGroupId) continue;

      const seenInSheet = new Set();
      for (const row of sheet.rows) {
        const rhic = String(row.rhic || '').trim().slice(0, 30);
        const name = String(row.name || '').trim().slice(0, 255);
        const p1 = Number(row.p1);
        const p2 = Number(row.p2);
        const p3 = Number(row.p3);

        if (!rhic || !name || seenInSheet.has(rhic) || !Number.isFinite(p1) || !Number.isFinite(p2) || !Number.isFinite(p3) || p1 < 0 || p2 < 0 || p3 < 0) {
          skippedRows += 1;
          continue;
        }
        seenInSheet.add(rhic);

        if (!serviceMap.has(rhic)) {
          serviceMap.set(rhic, {
            rhic_code: rhic,
            ichi_code: row.ichi ? String(row.ichi).trim().slice(0, 30) : null,
            speciality: row.speciality ? String(row.speciality).trim().slice(0, 80) : null,
            name,
            service_type: mapSpecialityToServiceType(row.speciality),
          });
        }
        validPrices.push({
          rhic_code: rhic,
          tariff_group_id: tariffGroupId,
          p1: Math.round(p1 * 100) / 100,
          p2: Math.round(p2 * 100) / 100,
          p3: Math.round(p3 * 100) / 100,
        });
      }
    }

    // Load existing rhic_code -> id map
    const [existingServices] = await conn.execute(`SELECT id, rhic_code FROM services`);
    const rhicToId = new Map(existingServices.map((s) => [s.rhic_code, Number(s.id)]));

    for (const srv of serviceMap.values()) {
      if (rhicToId.has(srv.rhic_code)) {
        const sid = rhicToId.get(srv.rhic_code);
        await conn.execute(
          `UPDATE services SET ichi_code = ?, speciality = ?, name = ?, service_type = ?, updated_by = ? WHERE id = ?`,
          [srv.ichi_code, srv.speciality, srv.name, srv.service_type, actorId, sid]
        );
        servicesUpdated += 1;
      } else {
        const [ins] = await conn.execute(
          `INSERT INTO services (rhic_code, ichi_code, speciality, name, service_type, unit, billing_trigger, is_active, updated_by)
           VALUES (?, ?, ?, ?, ?, 'service', 'on_completion', 1, ?)`,
          [srv.rhic_code, srv.ichi_code, srv.speciality, srv.name, srv.service_type, actorId]
        );
        rhicToId.set(srv.rhic_code, ins.insertId);
        servicesInserted += 1;
      }
    }

    // Batch upsert service_prices in chunks of 500
    const chunkSize = 500;
    for (let i = 0; i < validPrices.length; i += chunkSize) {
      const chunk = validPrices.slice(i, i + chunkSize);
      const valuesSql = chunk.map(() => `(?, ?, ?, ?, ?, 'RWF', 1, ?)`).join(', ');
      const params = [];
      for (const vp of chunk) {
        const sid = rhicToId.get(vp.rhic_code);
        params.push(sid, vp.tariff_group_id, vp.p1, vp.p2, vp.p3, actorId);
      }
      await conn.execute(
        `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, currency, is_active, updated_by)
         VALUES ${valuesSql}
         ON DUPLICATE KEY UPDATE
           price_level1 = VALUES(price_level1),
           price_level2 = VALUES(price_level2),
           price_level3 = VALUES(price_level3),
           currency = 'RWF',
           is_active = 1,
           updated_by = VALUES(updated_by)`,
        params
      );
      pricesUpserted += chunk.length;
    }

    const importNo = generateCode('TIMP');
    const [impIns] = await conn.execute(
      `INSERT INTO tariff_imports
         (import_no, filename, file_sha256, sheets_processed, services_inserted, services_updated, prices_upserted, skipped_rows, notes, imported_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        importNo,
        path.basename(xlsxPath),
        fileSha256,
        parsed.sheets.length,
        servicesInserted,
        servicesUpdated,
        pricesUpserted,
        skippedRows,
        'Official Rwanda Health Services Tariff 2025-2027 import',
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'tariff_imports',
        recordId: impIns.insertId,
        newValue: {
          import_no: importNo,
          filename: path.basename(xlsxPath),
          file_sha256: fileSha256,
          services_inserted: servicesInserted,
          services_updated: servicesUpdated,
          prices_upserted: pricesUpserted,
          skipped_rows: skippedRows,
        },
        ...requestMeta,
      },
      conn
    );

    return {
      import_no: importNo,
      filename: path.basename(xlsxPath),
      file_sha256: fileSha256,
      sheets_processed: parsed.sheets.length,
      services_inserted: servicesInserted,
      services_updated: servicesUpdated,
      prices_upserted: pricesUpserted,
      skipped_rows: skippedRows,
    };
  });
}

async function listTariffImports() {
  const [rows] = await pool.execute(
    `SELECT ti.*, u.full_name AS imported_by_name
     FROM tariff_imports ti
     LEFT JOIN users u ON u.id = ti.imported_by
     ORDER BY ti.id DESC`
  );
  return rows;
}

module.exports = {
  mapSpecialityToServiceType,
  importOfficialTariffWorkbook,
  listTariffImports,
};
