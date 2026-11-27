// Every visit as one row, with the person's details from their record.
// Students, faculty and visitors each have their own attendance table (one row per
// visit, Time In and Time Out together, from a kiosk card tap ('rfid') or entered
// by staff ('manual')); this reads them as one list with a `category` column
// ('student', 'faculty', 'visitor'). student_name / student_id hold the person's
// name and ID whatever the category. course is the program for students, the
// department for faculty and the affiliation for visitors; only students have a
// year level.
//
// visitsSql(fromDay, toDay, category) only reads visits that started around those
// school days ('YYYY-MM-DD', the school's local days), which is much faster on a
// large table, and only the one category when it is given. Callers still filter by
// the exact day.
import { config } from './config.js';
import { CATEGORIES } from './people.js';

const OFFSET_MIN = Math.trunc(config.attendance.utcOffsetMinutes);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function bound(day, addDays) {
  if (!DAY.test(day)) throw new Error(`Invalid day ${day}`);
  const t = Date.parse(`${day}T00:00:00Z`) + addDays * 86_400_000 - OFFSET_MIN * 60_000;
  return new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}

const ANONYMOUS_KEY = `CONCAT('V-', SUBSTRING(SHA2(COALESCE(a.rfid_number, CONCAT('manual-', a.id)), 256), 1, 12)) COLLATE utf8mb4_unicode_ci`;

const categoriesFor = (category) => {
  if (category && !CATEGORIES[category]) throw new Error(`Invalid category ${category}`);
  return category ? [CATEGORIES[category]] : Object.values(CATEGORIES);
};

export function visitsSql(fromDay = null, toDay = null, category = null) {
  // The bounds are built here from checked dates, never from user text.
  const range = [
    fromDay ? `a.time_in >= '${bound(fromDay, -1)}'` : '',
    toDay ? `a.time_in < '${bound(toDay, 2)}'` : '',
  ].filter(Boolean);
  const where = range.length ? `WHERE ${range.join(' AND ')}` : '';
  return categoriesFor(category)
    .map((c) => {
      const visitor = c.key === 'visitor';
      return `
  SELECT CAST('${c.key}' AS CHAR(10)) AS category,
         CAST(a.type AS CHAR(10)) AS attendance_type,
         a.id AS source_id,
         ${visitor ? "COALESCE(p.full_name, 'Visitor')" : 'p.full_name'} AS student_name,
         ${visitor ? `COALESCE(p.${c.idColumn}, ${ANONYMOUS_KEY})` : `p.${c.idColumn}`} AS student_id,
         CAST(${visitor ? `COALESCE(p.${c.groupColumn}, '')` : `p.${c.groupColumn}`} AS CHAR(100)) AS course,
         CAST(p.gender AS CHAR(10)) AS gender,
         ${c.key === 'student' ? 'CAST(p.year_level AS UNSIGNED)' : 'CAST(NULL AS UNSIGNED)'} AS year_level,
         a.time_in AS time_in,
         a.time_out AS time_out,
         ${visitor ? 'CAST(a.visitor_data_id IS NULL AS UNSIGNED)' : 'CAST(0 AS UNSIGNED)'} AS anonymous
    FROM ${c.attendance} a
    ${visitor ? 'LEFT JOIN' : 'JOIN'} ${c.records} p ON p.id = a.${c.fk}
   ${where}`;
    })
    .join('\n  UNION ALL');
}

// Just the Time In of every visit (for the years and the first day that have visits).
export function visitStartsSql(category = null) {
  return categoriesFor(category)
    .map((c) => `SELECT time_in FROM ${c.attendance}`)
    .join(' UNION ALL ');
}

export const VISITS_SQL = visitsSql();
