import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { MANAGER_ROLES } from '../config.js';
import { recordAudit } from '../audit.js';
import { publish } from '../events.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateFacultyRecord, validateVisitorRecord } from '../validation.js';
import { CATEGORIES, findOwner, ownerText } from '../people.js';
import { addPhotoRoutes, photoUrl, removePhotoFile } from '../photos.js';

// Faculty and visitor records, managed by signed-in admins (the same access as
// the student records). One router per category, built from the settings below.

const PAGE_SIZE_MAX = 100;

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
