import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { MANAGER_ROLES } from '../config.js';
import { recordAudit } from '../audit.js';
import { publish } from '../events.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateFacultyRecord, validateVisitorRecord } from '../validation.js';
import { CATEGORIES, findOwner, ownerText, allRfidNumbers } from '../people.js';
import { parseCsv } from '../csv.js';
import { addPhotoRoutes, photoUrl, removePhotoFile } from '../photos.js';

// Faculty and visitor records, managed by signed-in admins (the same access as
// the student records). One router per category, built from the settings below.

const PAGE_SIZE_MAX = 100;
const BATCH = 500;
const chunk = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += BATCH) out.push(list.slice(i, i + BATCH));
  return out;
};

const FACULTY_HEADERS = {
  rfidNumber: ['rfidnumber', 'rfid', 'rfidno', 'cardnumber', 'card'],
  facultyId: ['facultyid', 'facultynumber', 'facultyno', 'employeeid', 'id'],
  fullName: ['fullname', 'name', 'facultyname'],
  department: ['department', 'dept'],
  gender: ['gender', 'sex'],
};
const FACULTY_COLUMN_NAMES = {
  rfidNumber: 'rfid_number',
  facultyId: 'faculty_id',
  fullName: 'full_name',
  department: 'department',
  gender: 'gender',
};

const SETTINGS = {
  faculty: {
    validate: validateFacultyRecord,
    word: 'faculty member',
    columns: 'id, rfid_number, faculty_id, full_name, department, gender, status, photo_path',
    toRecord: (r) => ({
      id: r.id,
      rfidNumber: r.rfid_number,
      facultyId: r.faculty_id,
      fullName: r.full_name,
      department: r.department,
      gender: r.gender,
      status: r.status,
      photoUrl: photoUrl(r.photo_path),
    }),
    describe: (v, idText) => `${v.fullName} (${idText}), ${v.department}`,
  },
  visitor: {
    validate: validateVisitorRecord,
    word: 'visitor',
    columns: 'id, rfid_number, visitor_id, full_name, affiliation, gender, status',
    toRecord: (r) => ({
      id: r.id,
      rfidNumber: r.rfid_number,
      visitorId: r.visitor_id,
      fullName: r.full_name,
      affiliation: r.affiliation,
      gender: r.gender,
      status: r.status,
    }),
    describe: (v, idText) => `${v.fullName} (${idText})${v.affiliation ? `, ${v.affiliation}` : ''}`,
  },
};

// The next free visitor ID (VIS-00001, VIS-00002, ...). Called inside the
// transaction that inserts the visitor, with the table locked for the read.
async function nextVisitorId(tx) {
  const [row] = await tx.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(visitor_id, 5) AS UNSIGNED)), 0) AS n
       FROM visitors_data WHERE visitor_id REGEXP '^VIS-[0-9]+$' FOR UPDATE`
  );
  return `VIS-${String(Number(row.n) + 1).padStart(5, '0')}`;
}

// A card number or ID that already belongs to someone (in any of the three record
// tables) is refused with a message naming who has it.
async function checkTaken(category, values, except = null) {
  const fields = {};
  const card = await findOwner('rfid', values.rfidNumber, except);
  if (card) fields.rfidNumber = `This RFID number is already assigned to ${ownerText(card)}.`;
  if (category === 'faculty') {
    const holder = await findOwner('id', values.facultyId, except);
    if (holder) fields.facultyId = `This ID is already used by ${ownerText(holder)}.`;
  }
  if (Object.keys(fields).length) throw httpError(409, 'That RFID number or ID is already registered.', fields);
}

export function peopleRouter(category) {
  const c = CATEGORIES[category];
  const s = SETTINGS[category];
  const router = Router();
  router.use(requireAuth, requireRole(...MANAGER_ROLES));

  const read = async (id) => (await query(`SELECT ${s.columns} FROM ${c.records} WHERE id = ?`, [id]))[0];

  router.get('/', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
      const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), PAGE_SIZE_MAX);
      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const group = typeof req.query.group === 'string' ? req.query.group.trim().slice(0, 100) : '';
      const rfid = typeof req.query.rfid === 'string' ? req.query.rfid : '';
      const status = typeof req.query.status === 'string' ? req.query.status : 'active';
      if (!['active', 'inactive', 'all'].includes(status)) throw httpError(400, 'Invalid status filter.');
      if (!['', 'with', 'without'].includes(rfid)) throw httpError(400, 'Invalid RFID filter.');

      const clauses = [];
      const params = [];
      if (rfid === 'with') clauses.push("(rfid_number IS NOT NULL AND rfid_number <> '')");
      if (rfid === 'without') clauses.push("(rfid_number IS NULL OR rfid_number = '')");
      if (q) {
        const like = `%${q.replace(/[|%_]/g, '|$&')}%`;
        clauses.push(
          `(full_name LIKE ? ESCAPE '|' OR ${c.idColumn} LIKE ? ESCAPE '|' OR ${c.groupColumn} LIKE ? ESCAPE '|' OR rfid_number LIKE ? ESCAPE '|')`
        );
        params.push(like, like, like, like);
      }
      if (group) {
        clauses.push(`${c.groupColumn} = ?`);
        params.push(group);
      }
      if (status !== 'all') {
        clauses.push('status = ?');
        params.push(status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

      const [{ total }] = await query(`SELECT COUNT(*) AS total FROM ${c.records} ${where}`, params);
      const rows = await query(
        `SELECT ${s.columns} FROM ${c.records} ${where}
          ORDER BY full_name ASC, id ASC
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params
      );
      const groups = (
        await query(`SELECT DISTINCT ${c.groupColumn} AS g FROM ${c.records} WHERE ${c.groupColumn} <> '' ORDER BY g ASC`)
      ).map((r) => r.g);
      res.set('Cache-Control', 'no-store');
      res.json({ total: Number(total), page, pageSize, groups, records: rows.map(s.toRecord) });
    } catch (err) {
      next(err);
    }
  });

  if (category === 'faculty') {
    // Like the student import: the file is checked first, and nothing is saved
    // until the request is sent again with commit set to true.
    router.post('/import', async (req, res, next) => {
      try {
        const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
        const commit = req.body?.commit === true;
        if (!csv.trim()) throw httpError(400, 'The file is empty.');

        const table = parseCsv(csv);
        if (table.length < 2) throw httpError(400, 'The file needs a header row and at least one faculty member.');

        const norm = (h) => h.toLowerCase().replace(/[^a-z]/g, '');
        const columnOf = {};
        table[0].cells.forEach((h, i) => {
          const field = Object.keys(FACULTY_HEADERS).find((f) => FACULTY_HEADERS[f].includes(norm(h)));
          if (field && columnOf[field] === undefined) columnOf[field] = i;
        });
        const missing = Object.keys(FACULTY_HEADERS).filter((f) => f !== 'rfidNumber' && columnOf[f] === undefined);
        if (missing.length) {
          throw httpError(400, `Missing column${missing.length > 1 ? 's' : ''}: ${missing.map((m) => FACULTY_COLUMN_NAMES[m]).join(', ')}.`);
        }

        const existing = new Map(
          (await query('SELECT faculty_id, full_name, status FROM faculty_data')).map((r) => [String(r.faculty_id).toUpperCase(), r])
        );
        // An ID held by a student or a visitor cannot be given to faculty.
        const otherIds = new Map();
        for (const [records, column, who] of [
          ['students_data', 'student_id', 'student'],
          ['visitors_data', 'visitor_id', 'visitor'],
        ]) {
          for (const r of await query(`SELECT ${column} AS id, full_name FROM ${records}`)) {
            otherIds.set(String(r.id).toUpperCase(), `${who} ${r.full_name}`);
          }
        }
        const takenRfid = await allRfidNumbers();

        const queue = [];
        const skippedRows = [];
        const failedRows = [];
        const firstLine = new Map();
        for (const { line, cells } of table.slice(1)) {
          const raw = Object.fromEntries(
            Object.keys(FACULTY_HEADERS).map((f) => [f, columnOf[f] === undefined ? '' : cells[columnOf[f]] ?? ''])
          );
          const { errors, values } = s.validate(raw);
          if (Object.keys(errors).length) {
            failedRows.push({ line, name: raw.fullName.trim(), reason: Object.values(errors).join(' ') });
            continue;
          }

          if (firstLine.has(values.facultyId)) {
            skippedRows.push({ line, name: values.fullName, reason: `This faculty ID was already handled on line ${firstLine.get(values.facultyId)} of the file.` });
            continue;
          }
          firstLine.set(values.facultyId, line);

          const current = existing.get(values.facultyId);
          if (current) {
            skippedRows.push({
              line,
              name: current.full_name,
              reason: current.status === 'inactive' ? 'This faculty member is inactive and was skipped.' : 'Already registered. Nothing was changed.',
            });
            continue;
          }
          const other = otherIds.get(values.facultyId);
          if (other) {
            failedRows.push({ line, name: values.fullName, reason: `This ID is already used by ${other}.` });
            continue;
          }
          if (values.rfidNumber && takenRfid.has(values.rfidNumber)) {
            failedRows.push({ line, name: values.fullName, reason: 'RFID number already in use.' });
            continue;
          }
          if (values.rfidNumber) takenRfid.add(values.rfidNumber);
          queue.push({
            line,
            values,
            preview: {
              rfidNumber: values.rfidNumber,
              facultyId: values.facultyId,
              fullName: values.fullName,
              department: values.department,
              gender: values.gender,
            },
          });
        }

        let added = queue.length;
        if (commit) {
          const outcome = await withTransaction(async (tx) => {
            const done = { added: 0, failed: [] };
            for (const item of queue) {
              try {
                await tx.query(
                  'INSERT INTO faculty_data (rfid_number, faculty_id, full_name, department, gender) VALUES (?, ?, ?, ?, ?)',
                  [item.values.rfidNumber, item.values.facultyId, item.values.fullName, item.values.department, item.values.gender]
                );
                done.added += 1;
              } catch (err) {
                if (err.code !== 'ER_DUP_ENTRY') throw err;
                done.failed.push({ line: item.line, name: item.values.fullName, reason: 'RFID number or faculty ID already in use.' });
              }
            }
            return done;
          });
          added = outcome.added;
          failedRows.push(...outcome.failed);
          await recordAudit(
            req,
            'faculty.import',
            `Imported a CSV file: ${added} added, ${skippedRows.length} skipped, ${failedRows.length} failed`
          );
        }

        const byLine = (a, b) => a.line - b.line;
        res.json({
          committed: commit,
          total: table.length - 1,
          added,
          skipped: skippedRows.length,
          failed: failedRows.length,
          preview: queue.slice(0, 5).map((q) => q.preview),
          skippedRows: skippedRows.sort(byLine).slice(0, 100),
          failedRows: failedRows.sort(byLine).slice(0, 100),
        });
      } catch (err) {
        next(err);
      }
    });
  }

  if (category === 'faculty') {
    const switchStatus = (ids, from, to) =>
      withTransaction(async (tx) => {
        const changed = [];
        for (const part of chunk(ids)) {
          const found = await tx.query(
            `SELECT id, faculty_id, full_name FROM faculty_data WHERE id IN (${part.map(() => '?').join(',')}) AND status = ? FOR UPDATE`,
            [...part, from]
          );
          if (!found.length) continue;
          await tx.query(`UPDATE faculty_data SET status = ? WHERE id IN (${found.map(() => '?').join(',')})`, [to, ...found.map((f) => f.id)]);
          changed.push(...found);
        }
        return changed;
      });

    for (const [path, from, to, verb, past] of [
      ['deactivate', 'active', 'inactive', 'Deactivated', 'deactivated'],
      ['reactivate', 'inactive', 'active', 'Reactivated', 'reactivated'],
    ]) {
      router.post(`/${path}`, async (req, res, next) => {
        try {
          const ids = [...new Set((Array.isArray(req.body?.facultyIds) ? req.body.facultyIds : []).map(Number))];
          if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
            throw httpError(400, `Choose valid faculty members to ${path}.`);
          }
          const changed = await switchStatus(ids, from, to);
          for (const f of changed) await recordAudit(req, `faculty.${path}`, `${verb} faculty member ${f.full_name} (${f.faculty_id})`);
          if (changed.length) publish('attendance');
          res.json({ [past]: changed.length, unmatched: ids.length - changed.length });
        } catch (err) {
          next(err);
        }
      });
    }

    router.post('/deactivate/import', async (req, res, next) => {
      try {
        const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
        const commit = req.body?.commit === true;
        const table = parseCsv(csv);
        if (table.length < 2) throw httpError(400, 'Provide a CSV with a header and at least one faculty row.');
        const norm = (h) => h.toLowerCase().replace(/[^a-z]/g, '');
        const idCol = table[0].cells.findIndex((h) => FACULTY_HEADERS.facultyId.includes(norm(h)));
        if (idCol < 0) throw httpError(400, 'Missing column: faculty_id.');

        const rows = table.slice(1).map(({ line, cells }) => ({ line, id: (cells[idCol] || '').trim() }));
        const ids = [...new Set(rows.map((r) => r.id.toUpperCase()).filter(Boolean))];
        const found = [];
        for (const part of chunk(ids)) {
          found.push(
            ...(await query(
              `SELECT id, rfid_number, faculty_id, full_name, department, gender, status FROM faculty_data
                WHERE faculty_id IN (${part.map(() => '?').join(',')})`,
              part
            ))
          );
        }
        const byId = new Map(found.map((f) => [String(f.faculty_id).toUpperCase(), f]));

        const plan = [];
        const skippedRows = [];
        const failedRows = [];
        const firstLine = new Map();
        for (const { line, id } of rows) {
          const key = id.toUpperCase();
          const f = byId.get(key);
          if (!id) {
            failedRows.push({ line, reason: 'No faculty ID on this line.' });
          } else if (firstLine.has(key)) {
            skippedRows.push({ line, name: f?.full_name, reason: `This faculty ID was already handled on line ${firstLine.get(key)} of the file.` });
          } else {
            firstLine.set(key, line);
            if (!f) failedRows.push({ line, name: id, reason: 'This faculty ID is not in the faculty records.' });
            else if (f.status === 'inactive') skippedRows.push({ line, name: f.full_name, reason: 'This faculty member is already inactive.' });
            else plan.push({ line, faculty: f });
          }
        }

        let deactivated = plan.length;
        if (commit && plan.length) {
          const changed = await switchStatus(plan.map((p) => p.faculty.id), 'active', 'inactive');
          const changedIds = new Set(changed.map((f) => f.id));
          for (const p of plan) {
            if (!changedIds.has(p.faculty.id)) {
              skippedRows.push({ line: p.line, name: p.faculty.full_name, reason: 'This faculty member is already inactive.' });
            }
          }
          deactivated = changed.length;
          for (const f of changed) {
            await recordAudit(req, 'faculty.deactivate', `Deactivated faculty member ${f.full_name} (${f.faculty_id}) by CSV import`);
          }
          if (changed.length) publish('attendance');
        }

        const byLine = (a, b) => a.line - b.line;
        res.json({
          committed: commit,
          total: rows.length,
          deactivated,
          skipped: skippedRows.length,
          failed: failedRows.length,
          preview: plan.slice(0, 5).map((p) => ({
            rfidNumber: p.faculty.rfid_number,
            facultyId: p.faculty.faculty_id,
            fullName: p.faculty.full_name,
            department: p.faculty.department,
            gender: p.faculty.gender,
          })),
          skippedRows: skippedRows.sort(byLine).slice(0, 100),
          failedRows: failedRows.sort(byLine).slice(0, 100),
        });
      } catch (err) {
        next(err);
      }
    });
  }

  router.post('/', async (req, res, next) => {
    try {
      const { errors, values } = s.validate(req.body);
      if (Object.keys(errors).length) throw httpError(400, 'Check the highlighted fields and try again.', errors);
      await checkTaken(category, values);

      const { id, idText } = await withTransaction(async (tx) => {
        if (category === 'faculty') {
          const r = await tx.query(
            'INSERT INTO faculty_data (rfid_number, faculty_id, full_name, department, gender) VALUES (?, ?, ?, ?, ?)',
            [values.rfidNumber, values.facultyId, values.fullName, values.department, values.gender]
          );
          return { id: r.insertId, idText: values.facultyId };
        }
        const visitorId = await nextVisitorId(tx);
        const r = await tx.query(
          'INSERT INTO visitors_data (rfid_number, visitor_id, full_name, affiliation, gender) VALUES (?, ?, ?, ?, ?)',
          [values.rfidNumber, visitorId, values.fullName, values.affiliation, values.gender]
        );
        return { id: r.insertId, idText: visitorId };
      }).catch((err) => {
        if (err.code === 'ER_DUP_ENTRY') throw httpError(409, 'That RFID number or ID is already registered.');
        throw err;
      });

      await recordAudit(req, `${category}.add`, `Added ${s.word} ${s.describe(values, idText)}`);
      res.status(201).json({ record: s.toRecord(await read(id)), message: `${c.label} added.` });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid record.');
      const { errors, values } = s.validate(req.body);
      if (Object.keys(errors).length) throw httpError(400, 'Check the highlighted fields and try again.', errors);

      const before = await read(id);
      if (!before) throw httpError(404, 'Record not found.');
      await checkTaken(category, values, { category, id });

      try {
        if (category === 'faculty') {
          await query(
            'UPDATE faculty_data SET rfid_number = ?, faculty_id = ?, full_name = ?, department = ?, gender = ? WHERE id = ?',
            [values.rfidNumber, values.facultyId, values.fullName, values.department, values.gender, id]
          );
        } else {
          await query('UPDATE visitors_data SET rfid_number = ?, full_name = ?, affiliation = ?, gender = ? WHERE id = ?', [
            values.rfidNumber,
            values.fullName,
            values.affiliation,
            values.gender,
            id,
          ]);
        }
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') throw httpError(409, 'That RFID number or ID is already registered.');
        throw err;
      }

      publish('attendance');
      const idText = category === 'faculty' ? values.facultyId : before.visitor_id;
      await recordAudit(req, `${category}.edit`, `Edited ${s.word} ${s.describe(values, idText)}`);
      res.json({ record: s.toRecord(await read(id)) });
    } catch (err) {
      next(err);
    }
  });

  if (category === 'faculty') {
    addPhotoRoutes(router, { category: 'faculty', table: 'faculty_data', idColumn: 'faculty_id', word: 'faculty member' });
  }

  router.delete('/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid record.');
      const before = await read(id);
      if (!before) throw httpError(404, 'Record not found.');

      try {
        await query(`DELETE FROM ${c.records} WHERE id = ?`, [id]);
      } catch (err) {
        if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_ROW_IS_REFERENCED') {
          throw httpError(409, `This ${s.word} has attendance records, so the record cannot be deleted. Deactivate it instead.`);
        }
        throw err;
      }

      if (category === 'faculty') await removePhotoFile(before.photo_path);
      publish('attendance');
      await recordAudit(req, `${category}.delete`, `Deleted ${s.word} ${before.full_name} (${before[c.idColumn]})`);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Deactivate or reactivate one record. An inactive card is refused at the kiosk
  // and the person cannot be timed in manually; their history is kept.
  for (const [path, from, to, verb] of [
    ['deactivate', 'active', 'inactive', 'Deactivated'],
    ['reactivate', 'inactive', 'active', 'Reactivated'],
  ]) {
    router.post(`/:id/${path}`, async (req, res, next) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid record.');
        const before = await read(id);
        if (!before) throw httpError(404, 'Record not found.');
        const result = await query(`UPDATE ${c.records} SET status = ? WHERE id = ? AND status = ?`, [to, id, from]);
        if (result.affectedRows) {
          publish('attendance');
          await recordAudit(req, `${category}.${path}`, `${verb} ${s.word} ${before.full_name} (${before[c.idColumn]})`);
        }
        res.json({ record: s.toRecord(await read(id)) });
      } catch (err) {
        next(err);
      }
    });
  }

  return router;
}
