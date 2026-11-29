import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { ATTENDANCE_ROLES, config } from '../config.js';
import { recordAudit } from '../audit.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { publish } from '../events.js';
import { ensureStudentsTable } from './kiosk.js';
import { lockPerson, closeStaleVisits, findOpenVisit, startOfLocalDay, closeStaleAnonymousVisits, nextVisitorNumber } from '../attendance.js';
import { CATEGORIES, parseCategory } from '../people.js';
import { libraryStatus } from '../libraryHours.js';

const router = Router();

// Same access as the kiosk screen: signed-in admins only.
router.use(requireAuth, requireRole(...ATTENDANCE_ROLES));

// Manual entries of all three categories as one list. Each row has the person's
// details from their record: the program (students), department (faculty) or
// affiliation (visitors) is sent as "course", and only students have a year level.
// The table and column names come from CATEGORIES, never from user input.
const branch = (c) => {
  const visitor = c.key === 'visitor';
  return `
  SELECT '${c.key}' AS category, a.id,
         ${visitor ? `COALESCE(p.${c.idColumn}, '')` : `p.${c.idColumn}`} AS student_id,
         ${visitor ? "COALESCE(p.full_name, CONCAT('Visitor #', a.visitor_no), 'Visitor')" : 'p.full_name'} AS student_name,
         CAST(${visitor ? `COALESCE(p.${c.groupColumn}, '')` : `p.${c.groupColumn}`} AS CHAR(100)) AS course,
         ${c.key === 'student' ? 'CAST(p.year_level AS UNSIGNED)' : 'CAST(NULL AS UNSIGNED)'} AS year_level,
         CAST(p.gender AS CHAR(10)) AS gender, a.time_in, a.time_out,
         ${visitor ? 'CAST(a.visitor_data_id IS NULL AS UNSIGNED)' : 'CAST(0 AS UNSIGNED)'} AS anonymous
    FROM ${c.attendance} a ${visitor ? 'LEFT JOIN' : 'JOIN'} ${c.records} p ON p.id = a.${c.fk}
   WHERE a.type = 'manual'`;
};
const manualSql = (category = null) =>
  (category ? [CATEGORIES[category]] : Object.values(CATEGORIES)).map(branch).join('\n  UNION ALL\n');
const COLUMNS = 'm.category, m.id, m.student_id, m.student_name, m.course, m.year_level, m.gender, m.time_in, m.time_out, m.anonymous';
const fromManual = (category = null) => `FROM (${manualSql(category)}) m`;

const yearText = (n) => (n ? `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} Year` : 'no year level');

// Dates come back from MySQL as UTC and are sent as ISO strings; the browser
// shows them in the viewer's own time zone.
const iso = (d) => (d ? new Date(d).toISOString() : null);

function toRecord(row) {
  return {
    key: `${row.category}-${row.id}`,
    id: row.id,
    category: row.category,
    studentId: Number(row.anonymous) ? null : row.student_id,
    anonymous: Boolean(Number(row.anonymous)),
    name: row.student_name,
    course: row.course,
    yearLevel: row.year_level === null ? null : Number(row.year_level),
    gender: row.gender,
    timeIn: iso(row.time_in),
    timeOut: iso(row.time_out),
  };
}

// Search the student, faculty and visitor records by name or ID, so staff can fill
// in the form from a match. ?category= limits the search to one kind. Only what
// the form needs is returned (never the RFID number).
router.get('/students', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
    const category = parseCategory(req.query.category);
    res.set('Cache-Control', 'no-store');
    if (q.length < 2) return res.json({ students: [] });

    await ensureStudentsTable();
    // "|" is the escape character, so a typed % or _ is matched literally.
    const like = `%${q.replace(/[|%_]/g, '|$&')}%`;
    const since = startOfLocalDay();
    const found = await Promise.all(
      (category ? [CATEGORIES[category]] : Object.values(CATEGORIES)).map((c) =>
        query(
          `SELECT '${c.key}' AS category, p.${c.idColumn} AS person_id, p.full_name,
                  p.${c.groupColumn} AS detail,
                  ${c.key === 'student' ? 'p.year_level' : 'NULL'} AS year_level, p.gender,
                  p.status = 'inactive' AS inactive,
                  EXISTS (SELECT 1 FROM ${c.attendance} a
                           WHERE a.${c.fk} = p.id AND a.time_out IS NULL
                             AND a.time_in >= ?) AS timed_in
             FROM ${c.records} p
            WHERE p.full_name LIKE ? ESCAPE '|' OR p.${c.idColumn} LIKE ? ESCAPE '|'
            ORDER BY p.full_name ASC
            LIMIT 8`,
          [since, like, like]
        )
      )
    );
    const rows = found.flat().sort((a, b) => a.full_name.localeCompare(b.full_name)).slice(0, 8);
    res.json({
      students: rows.map((r) => ({
        category: r.category,
        studentId: r.person_id,
        name: r.full_name,
        course: r.detail,
        yearLevel: r.year_level === null ? null : Number(r.year_level),
        gender: r.gender,
        timedIn: Boolean(r.timed_in),
        inactive: Boolean(r.inactive),
      })),
    });
  } catch (err) {
    next(err);
  }
});

const PAGE_SIZES = [10, 25, 50, 100];
const OFFSET_MIN = Math.trunc(config.attendance.utcOffsetMinutes);
const DAY_SQL = `DATE_FORMAT(DATE_ADD(m.time_in, INTERVAL ${OFFSET_MIN} MINUTE), '%Y-%m-%d')`;

function listFilters(q) {
  const where = [];
  const params = [];
  const category = parseCategory(q.category);

  const search = typeof q.search === 'string' ? q.search.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
  if (search) {
    const like = `%${search.replace(/[|%_]/g, '|$&')}%`;
    where.push(`(m.student_name LIKE ? ESCAPE '|' OR m.student_id LIKE ? ESCAPE '|')`);
    params.push(like, like);
  }

  const status = q.status ?? 'all';
  if (!['all', 'in', 'out'].includes(status)) throw httpError(400, 'Invalid status.');
  if (status === 'in') where.push('m.time_out IS NULL');
  if (status === 'out') where.push('m.time_out IS NOT NULL');

  if (q.date !== undefined && q.date !== '') {
    const ok = typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) && !Number.isNaN(Date.parse(`${q.date}T00:00:00Z`));
    if (!ok) throw httpError(400, 'Invalid date.');
    where.push(`${DAY_SQL} = ?`);
    params.push(q.date);
  }

  // Always ends in a WHERE, so more conditions can be added with AND.
  return { from: fromManual(category), clause: `WHERE ${where.length ? where.join(' AND ') : '1 = 1'}`, params };
}

function listPaging(q) {
  let pageSize = 25;
  if (q.pageSize !== undefined && q.pageSize !== '') {
    pageSize = typeof q.pageSize === 'string' && /^\d{1,3}$/.test(q.pageSize) ? Number(q.pageSize) : 0;
    if (!PAGE_SIZES.includes(pageSize)) throw httpError(400, 'Invalid page size.');
  }
  let page = 1;
  if (q.page !== undefined && q.page !== '') {
    page = typeof q.page === 'string' && /^\d{1,7}$/.test(q.page) ? Number(q.page) : 0;
    if (page < 1) throw httpError(400, 'Invalid page.');
  }
  return { page, pageSize };
}

router.get('/', async (req, res, next) => {
  try {
    const { from, clause, params } = listFilters(req.query);
    const { page: wanted, pageSize } = listPaging(req.query);

    const counted = await query(`SELECT COUNT(*) AS total ${from} ${clause}`, params);
    const total = Number(counted[0].total);
    const totalPages = Math.max(Math.ceil(total / pageSize), 1);
    const page = Math.min(wanted, totalPages);

    const rows = await query(
      `SELECT ${COLUMNS}, ${DAY_SQL} AS day ${from} ${clause}
        ORDER BY m.time_in DESC, m.category, m.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );

    const days = [...new Set(rows.map((r) => r.day))];
    const dayCounts = {};
    if (days.length) {
      const perDay = await query(
        `SELECT ${DAY_SQL} AS day, COUNT(*) AS entries ${from} ${clause}
          AND ${DAY_SQL} IN (${days.map(() => '?').join(',')})
          GROUP BY day`,
        [...params, ...days]
      );
      perDay.forEach((d) => {
        dayCounts[d.day] = Number(d.entries);
      });
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      today: new Date(Date.now() + OFFSET_MIN * 60 * 1000).toISOString().slice(0, 10),
      records: rows.map((r) => ({ ...toRecord(r), day: r.day })),
      dayCounts,
      total,
      page,
      pageSize,
      totalPages,
    });
  } catch (err) {
    next(err);
  }
});

// Manual entries are only for people in the records (students, faculty or
// visitors); the entry links to the record, which is where its details come from.
const NOT_FOUND = {
  student: 'This student is not in the student records.',
  faculty: 'This faculty member is not in the faculty records.',
  visitor: 'This visitor is not in the visitor records.',
};
async function resolvePerson(body, forced = null) {
  const category = forced || parseCategory(body?.category ?? 'student', { allowAll: false });
  const c = CATEGORIES[category];
  const personId = typeof body?.studentId === 'string' ? body.studentId.trim() : '';
  if (!personId || personId.length > 32) {
    throw httpError(400, 'Choose someone from the records.', { studentId: 'Choose someone from the records.' });
  }
  await ensureStudentsTable();
  const rows = await query(
    `SELECT id, ${c.idColumn} AS student_id, full_name, ${c.groupColumn} AS course,
            ${category === 'student' ? 'year_level' : 'NULL AS year_level'}, gender, status
       FROM ${c.records} WHERE ${c.idColumn} = ?`,
    [personId]
  );
  const p = rows[0];
  if (!p) throw httpError(400, NOT_FOUND[category], { studentId: 'Not in the records.' });
  return { ...p, category };
}

// The category and entry number from the address (/:category/:id).
function entryParams(params) {
  const category = parseCategory(params.category, { allowAll: false });
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid record.');
  return { category, id, c: CATEGORIES[category] };
}

// Like the kiosk, Time In and Time Out are only recorded while the library is open
// (Settings > Library hours). Editing or deleting an entry is still allowed.
function requireLibraryOpen() {
  const status = libraryStatus();
  if (!status.open) {
    throw httpError(403, `The library is closed. Attendance can only be recorded during library hours: ${status.hours}.`, {
      libraryClosed: status.hours,
    });
  }
}

// Whether the library is open now, so the screen can say so before opening the form.
router.get('/library-status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(libraryStatus());
});

const alreadyIn = () =>
  httpError(409, 'This person is already timed in. Time them out first.', {
    studentId: 'Already timed in.',
  });

const LABEL = { student: 'student', faculty: 'faculty member', visitor: 'visitor' };
const entryText = (category, row) =>
  Number(row.anonymous) ? `${row.student_name} (no record)` : `${LABEL[category]} ${row.student_name} (${row.student_id})`;
const describe = (p) =>
  `${LABEL[p.category]} ${p.full_name} (${p.student_id})${p.course ? `, ${p.course}` : ''}${
    p.category === 'student' ? `, ${yearText(Number(p.year_level))}` : ''
  }`;

async function readEntry(category, id) {
  const rows = await query(`SELECT ${COLUMNS} ${fromManual(category)} WHERE m.id = ?`, [id]);
  return rows[0];
}

const REMEMBER_REQUEST_MS = 2 * 60 * 1000;
const issued = new Map();

function issueOnce(requestId, create) {
  const now = Date.now();
  for (const [key, value] of issued) if (now - value.at > REMEMBER_REQUEST_MS) issued.delete(key);
  if (requestId && issued.has(requestId)) return { fresh: false, id: issued.get(requestId).id };
  const id = create();
  if (requestId) {
    issued.set(requestId, { at: now, id });
    id.catch(() => issued.delete(requestId));
  }
  return { fresh: true, id };
}

const isAnonymousVisitor = (body) =>
  body?.category === 'visitor' && !(typeof body.studentId === 'string' && body.studentId.trim());

async function timeInAnonymousVisitor(req, res) {
  const requestId = typeof req.body?.requestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.body.requestId) ? req.body.requestId : null;
  const { fresh, id: pending } = issueOnce(requestId, async () => {
    await closeStaleAnonymousVisits();
    return withTransaction(async (tx) => {
      const visitorNo = await nextVisitorNumber(tx);
      const result = await tx.query(
        `INSERT INTO visitor_attendance (visitor_data_id, rfid_number, visitor_no, type, time_in) VALUES (NULL, NULL, ?, 'manual', UTC_TIMESTAMP())`,
        [visitorNo]
      );
      return result.insertId;
    });
  });
  const id = await pending;
  const row = await readEntry('visitor', id);
  if (fresh) {
    publish('attendance');
    await recordAudit(req, 'attendance.time_in', `Timed in ${row.student_name} (no record)`);
  }
  res.status(fresh ? 201 : 200).json({ record: toRecord(row) });
}

// Time In is the server's clock at the moment of submission.
router.post('/', async (req, res, next) => {
  try {
    requireLibraryOpen();
    if (isAnonymousVisitor(req.body)) return await timeInAnonymousVisitor(req, res);
    const person = await resolvePerson(req.body);
    if (person.status === 'inactive') throw httpError(409, `This ${LABEL[person.category]} is inactive and cannot be timed in.`);
    const c = CATEGORIES[person.category];

    const id = await withTransaction(async (tx) => {
      // One open visit per person, whether from the kiosk or a manual entry.
      await lockPerson(tx, person.category, person.id);
      await closeStaleVisits(tx, person.category, person.id);
      if (await findOpenVisit(tx, person.category, person.id)) throw alreadyIn();
      const result = await tx.query(
        `INSERT INTO ${c.attendance} (${c.fk}, type, time_in) VALUES (?, 'manual', UTC_TIMESTAMP())`,
        [person.id]
      );
      return result.insertId;
    });

    publish('attendance');
    await recordAudit(req, 'attendance.time_in', `Timed in ${describe(person)}`);
    res.status(201).json({ record: toRecord(await readEntry(person.category, id)) });
  } catch (err) {
    next(err);
  }
});

// Time Out is the server's clock at the moment of the request. Only an entry
// that is still open can be timed out, so a record is never closed twice.
router.post('/:category/:id/time-out', async (req, res, next) => {
  try {
    const { category, id, c } = entryParams(req.params);
    requireLibraryOpen();

    const result = await query(
      `UPDATE ${c.attendance} SET time_out = UTC_TIMESTAMP() WHERE id = ? AND type = 'manual' AND time_out IS NULL`,
      [id]
    );

    const row = await readEntry(category, id);
    if (!row) throw httpError(404, 'Record not found.');
    if (!result.affectedRows) throw httpError(409, 'This person was already timed out.');
    publish('attendance');
    await recordAudit(req, 'attendance.time_out', `Timed out ${entryText(category, row)}`);

    res.json({ record: toRecord(row) });
  } catch (err) {
    next(err);
  }
});

// Move an entry to a different person of the same category. The times are never changed here.
router.patch('/:category/:id', async (req, res, next) => {
  try {
    const { category, id, c } = entryParams(req.params);
    const person = await resolvePerson(req.body, category);
    await withTransaction(async (tx) => {
      await lockPerson(tx, category, person.id);
      const [entry] = await tx.query(`SELECT * FROM ${c.attendance} WHERE id = ? AND type = 'manual'`, [id]);
      if (!entry) throw httpError(404, 'Record not found.');
      if (category === 'visitor' && entry.visitor_data_id === null) {
        throw httpError(409, 'This visitor was recorded without a record, so there is no one to change it to. Delete the entry and record it again if needed.');
      }
      // An open entry cannot move to someone who already has an open visit.
      if (!entry.time_out) {
        const open = await findOpenVisit(tx, category, person.id);
        if (open && open.id !== id) throw alreadyIn();
      }
      await tx.query(`UPDATE ${c.attendance} SET ${c.fk} = ? WHERE id = ?`, [person.id, id]);
    });

    publish('attendance');
    await recordAudit(req, 'attendance.edit', `Edited a manual attendance entry: now ${describe(person)}, ${person.gender}`);
    res.json({ record: toRecord(await readEntry(category, id)) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:category/:id', async (req, res, next) => {
  try {
    const { category, id, c } = entryParams(req.params);

    const before = await readEntry(category, id);
    const result = await query(`DELETE FROM ${c.attendance} WHERE id = ? AND type = 'manual'`, [id]);
    if (!result.affectedRows) throw httpError(404, 'Record not found.');
    publish('attendance');
    await recordAudit(
      req,
      'attendance.delete',
      before ? `Deleted the manual attendance entry of ${entryText(category, before)}` : 'Deleted a manual attendance entry'
    );

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
