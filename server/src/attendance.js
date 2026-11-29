import { config } from './config.js';
import { query } from './db.js';
import { CATEGORIES } from './people.js';

// Shared rules for attendance visits (one row per visit: time_in, time_out).

const OFFSET_MS = Math.trunc(config.attendance.utcOffsetMinutes) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Start of the school's current local day, as a UTC Date.
export function startOfLocalDay(nowMs = Date.now()) {
  return new Date(Math.floor((nowMs + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS);
}

// SQL for the library's closing time on the local day of `col` (a UTC DATETIME),
// never earlier than `col` itself. Used to close a visit left open on an earlier day.
// Every number comes from the server configuration, never from user input.
export function closingTimeSql(col) {
  const off = Math.trunc(config.attendance.utcOffsetMinutes);
  const closeMin = config.library.closeHour * 60;
  return `GREATEST(${col}, DATE_ADD(DATE(DATE_ADD(${col}, INTERVAL ${off} MINUTE)), INTERVAL ${closeMin - off} MINUTE))`;
}

// Lock the person's record for the rest of the transaction, so two taps or
// submissions for the same student, faculty member or visitor are handled one
// after the other.
export async function lockPerson(tx, category, personId) {
  await tx.query(`SELECT id FROM ${CATEGORIES[category].records} WHERE id = ? FOR UPDATE`, [personId]);
}

// A visit left open on an earlier day (the person never timed out) is closed at
// that day's closing time, so it cannot block today's Time In.
export async function closeStaleVisits(tx, category, personId, nowMs = Date.now()) {
  const c = CATEGORIES[category];
  await tx.query(
    `UPDATE ${c.attendance} SET time_out = ${closingTimeSql('time_in')}
      WHERE ${c.fk} = ? AND time_out IS NULL AND time_in < ?`,
    [personId, startOfLocalDay(nowMs)]
  );
}

// The person's visit that is still open (at most one), or undefined.
export async function findOpenVisit(tx, category, personId) {
  const c = CATEGORIES[category];
  const rows = await tx.query(
    `SELECT id, type, time_in FROM ${c.attendance} WHERE ${c.fk} = ? AND time_out IS NULL ORDER BY time_in DESC, id DESC LIMIT 1`,
    [personId]
  );
  return rows[0];
}

export async function registerCard(rfid) {
  await query('INSERT IGNORE INTO visitor_cards (rfid_number) VALUES (?)', [rfid]);
}

export async function lockCard(tx, rfid) {
  await tx.query('SELECT rfid_number FROM visitor_cards WHERE rfid_number = ? FOR UPDATE', [rfid]);
}

export async function nextVisitorNumber(tx) {
  await tx.query('UPDATE visitor_sequence SET last_no = LAST_INSERT_ID(last_no + 1) WHERE id = 1');
  const [row] = await tx.query('SELECT LAST_INSERT_ID() AS n');
  return Number(row.n);
}

export async function visitorNumberForCard(tx, rfid) {
  const [card] = await tx.query('SELECT visitor_no FROM visitor_cards WHERE rfid_number = ? FOR UPDATE', [rfid]);
  if (card && card.visitor_no) return Number(card.visitor_no);
  const [known] = await tx.query(
    'SELECT visitor_no FROM visitor_attendance WHERE visitor_data_id IS NULL AND rfid_number = ? AND visitor_no IS NOT NULL ORDER BY id LIMIT 1',
    [rfid]
  );
  const number = known ? Number(known.visitor_no) : await nextVisitorNumber(tx);
  await tx.query('UPDATE visitor_cards SET visitor_no = ? WHERE rfid_number = ?', [number, rfid]);
  return number;
}

export async function closeStaleCardVisits(tx, rfid, nowMs = Date.now()) {
  await tx.query(
    `UPDATE visitor_attendance SET time_out = ${closingTimeSql('time_in')}
      WHERE visitor_data_id IS NULL AND rfid_number = ? AND time_out IS NULL AND time_in < ?`,
    [rfid, startOfLocalDay(nowMs)]
  );
}

export async function closeStaleAnonymousVisits(run = query, nowMs = Date.now()) {
  await run(
    `UPDATE visitor_attendance SET time_out = ${closingTimeSql('time_in')}
      WHERE visitor_data_id IS NULL AND time_out IS NULL AND time_in < ?`,
    [startOfLocalDay(nowMs)]
  );
}
