import { Router } from 'express';
import { cacheResponses } from '../responseCache.js';
import { query } from '../db.js';
import { config, ATTENDANCE_ROLES } from '../config.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { visitsSql } from '../visits.js';
import { CATEGORY_KEYS } from '../people.js';

const router = Router();

router.use(requireAuth, requireRole(...ATTENDANCE_ROLES));
router.use(cacheResponses());

const OFFSET_MIN = Math.trunc(config.attendance.utcOffsetMinutes);
const localDay = (col) => `DATE(DATE_ADD(${col}, INTERVAL ${OFFSET_MIN} MINUTE))`;

router.get('/summary', async (req, res, next) => {
  try {
    const today = new Date(Date.now() + OFFSET_MIN * 60 * 1000).toISOString().slice(0, 10);

    // Each person counts once a day; category plus ID keeps a student and a
    // faculty member with the same ID text apart.
    const rows = await query(
      `SELECT category,
              COUNT(DISTINCT CASE WHEN ${localDay('time_in')} = ? THEN student_id END) AS visits_today,
              COUNT(CASE WHEN time_out IS NULL AND ${localDay('time_in')} = ? THEN 1 END) AS inside_now,
              COUNT(CASE WHEN time_out IS NOT NULL AND ${localDay('time_out')} = ? THEN 1 END) AS timed_out_today,
              SUM(CASE WHEN time_out IS NOT NULL AND ${localDay('time_out')} = ?
                       THEN GREATEST(TIMESTAMPDIFF(SECOND, time_in, time_out), 0) END) AS stay_seconds,
              COUNT(CASE WHEN attendance_type = 'manual' AND ${localDay('time_in')} = ? THEN 1 END) AS manual_today
         FROM (${visitsSql(today, today)}) v
        GROUP BY category`,
      [today, today, today, today, today]
    );
    const per = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, { visitsToday: 0, insideNow: 0, timedOutToday: 0, manualToday: 0 }]));
    const r = { visits_today: 0, inside_now: 0, timed_out_today: 0, stay_seconds: 0, manual_today: 0 };
    for (const row of rows) {
      per[row.category] = {
        visitsToday: Number(row.visits_today),
        insideNow: Number(row.inside_now),
        timedOutToday: Number(row.timed_out_today),
        manualToday: Number(row.manual_today),
      };
      for (const key of Object.keys(r)) r[key] += Number(row[key] || 0);
    }
    r.avg_stay_seconds = r.timed_out_today ? r.stay_seconds / r.timed_out_today : null;

    const { openHour, closeHour, closedWeekdays } = config.library;
    res.set('Cache-Control', 'no-store');
    res.json({
      today,
      hours: { open: openHour, close: closeHour, closedWeekdays },
      visitsToday: Number(r.visits_today),
      insideNow: Number(r.inside_now),
      timedOutToday: Number(r.timed_out_today),
      averageStayMinutes: r.avg_stay_seconds === null ? null : Math.round(Number(r.avg_stay_seconds) / 60),
      manualToday: Number(r.manual_today),
      byCategory: per,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
