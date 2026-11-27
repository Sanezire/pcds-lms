import { query } from './db.js';
import { httpError } from './middleware/auth.js';

// The three kinds of library users. Each has its own records table and its own
// attendance table (one row per visit), with the same layout:
//   <records>(id, rfid_number, <idColumn>, full_name, ..., gender, status)
//   <attendance>(id, <fk>, type 'rfid'|'manual', time_in, time_out)
// Everything that works on attendance looks up the table and column names here.
// The names are fixed strings, never user input.
export const CATEGORIES = Object.freeze({
  student: Object.freeze({
    key: 'student',
    label: 'Student',
    plural: 'Students',
    records: 'students_data',
    attendance: 'attendance',
    fk: 'student_data_id',
    idColumn: 'student_id',
    // Program for students, department for faculty, affiliation for visitors.
    groupColumn: 'course',
  }),
  faculty: Object.freeze({
    key: 'faculty',
    label: 'Faculty',
    plural: 'Faculty',
    records: 'faculty_data',
    attendance: 'faculty_attendance',
    fk: 'faculty_data_id',
    idColumn: 'faculty_id',
    groupColumn: 'department',
  }),
  visitor: Object.freeze({
    key: 'visitor',
    label: 'Visitor',
    plural: 'Visitors',
    records: 'visitors_data',
    attendance: 'visitor_attendance',
    fk: 'visitor_data_id',
    idColumn: 'visitor_id',
    groupColumn: 'affiliation',
  }),
});

export const CATEGORY_KEYS = Object.freeze(Object.keys(CATEGORIES));

// A category from a request value. Empty means "all categories" (null).
export function parseCategory(value, { allowAll = true } = {}) {
  if ((value === undefined || value === '' || value === 'all') && allowAll) return null;
  if (typeof value === 'string' && CATEGORIES[value]) return value;
  throw httpError(400, 'Invalid category.');
}

// Who holds an RFID number or an ID, across all three record tables, so a card or
// an ID is never given to two people. `except` skips one record (when editing it).
export async function findOwner(column, value, except = null) {
  if (!value) return null;
  for (const c of Object.values(CATEGORIES)) {
    const col = column === 'id' ? c.idColumn : 'rfid_number';
    const rows = await query(`SELECT id, full_name FROM ${c.records} WHERE ${col} = ? LIMIT 1`, [value]);
    if (rows[0] && !(except && except.category === c.key && except.id === Number(rows[0].id))) {
      return { category: c.key, id: Number(rows[0].id), name: rows[0].full_name };
    }
  }
  return null;
}

// Every RFID number in use, upper-case, across all three tables.
export async function allRfidNumbers() {
  const sets = await Promise.all(
    Object.values(CATEGORIES).map((c) => query(`SELECT rfid_number FROM ${c.records} WHERE rfid_number IS NOT NULL AND rfid_number <> ''`))
  );
  return new Set(sets.flat().map((r) => String(r.rfid_number).toUpperCase()));
}

export const ownerText = (owner) => `${CATEGORIES[owner.category].label.toLowerCase()} ${owner.name}`;
