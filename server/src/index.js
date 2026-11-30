import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { pool } from './db.js';
import { purgeExpiredSessions } from './sessions.js';
import { closeStaleAnonymousVisits } from './attendance.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { requireCustomHeader } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import kioskRoutes from './routes/kiosk.js';
import manualAttendanceRoutes from './routes/manualAttendance.js';
import dashboardRoutes from './routes/dashboard.js';
import studentRoutes from './routes/students.js';
import { peopleRouter } from './routes/people.js';
import auditLogRoutes from './routes/auditLogs.js';
import { ensureSchema } from './migrate.js';
import { servePhoto } from './photos.js';
import { loadLibraryHours } from './libraryHours.js';
import settingsRoutes from './routes/settings.js';
import accountRoutes from './routes/accounts.js';
import statisticsRoutes from './routes/statistics.js';
import reportRoutes from './routes/reports.js';
import messageRoutes from './routes/messages.js';
import eventRoutes, { kioskStreamRouter, closeAllClients } from './events.js';

const app = express();

app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

app.use(helmet());
app.use(
  cors({
    origin: config.clientOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-Requested-With', 'X-Kiosk-Key'],
  })
);
// CSV imports and bulk (de)activation carry whole student lists, so those paths get
// a bigger body limit (rate limited with everything else under /api); every other
// path keeps the small one.
const bulkJson = express.json({ limit: '10mb' });
app.use('/api/students/import', bulkJson);
app.use('/api/faculty/import', bulkJson);
app.use('/api/students/deactivate', bulkJson);
app.use('/api/students/reactivate', bulkJson);
// An export can carry a long list of chosen programs, so it gets a larger body limit.
app.use('/api/reports', express.json({ limit: '64kb' }));
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

app.get('/api/health', (req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok' }));

// Live-update stream: one long-lived connection per open screen, so it sits
// outside the per-request rate limiter.
app.get('/api/photos/:file', servePhoto);

app.use('/api/events', eventRoutes);
app.use('/api/kiosk/events', kioskStreamRouter);

app.use('/api', apiLimiter, requireCustomHeader);
app.use('/api/auth', authRoutes);
app.use('/api/kiosk', kioskRoutes);
app.use('/api/manual-attendance', manualAttendanceRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/faculty', peopleRouter('faculty'));
app.use('/api/visitors', peopleRouter('visitor'));
app.use('/api/audit-logs', auditLogRoutes);
app.use('/api/statistics', statisticsRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/accounts', accountRoutes);

app.use('/api', (req, res) => {
  res.status(404).json({ error: { message: 'Not found.' } });
});

// Central error handler: known errors keep their status and message,
// anything unexpected is logged and returned as a generic 500.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(400).json({ error: { message: 'Invalid request body.' } });
  }
  if (err.status) {
    return res.status(err.status).json({ error: { message: err.message, fields: err.fields } });
  }
  console.error(err);
  res.status(500).json({ error: { message: 'Something went wrong on our side. Try again.' } });
});

// Bring an older database up to date (new roles, audit log table) before taking requests.
try {
  await ensureSchema();
} catch (err) {
  console.error('Could not update the database schema:', err.message);
}
try {
  await loadLibraryHours();
} catch (err) {
  console.error('Could not read the library hours, using the .env values:', err.message);
}

const server = app.listen(config.port, () => {
  console.log(`PCDS LRC API listening on http://localhost:${config.port}`);
});

const cleanup = setInterval(() => {
  purgeExpiredSessions().catch((err) => console.error('Session cleanup failed:', err.message));
}, 60 * 60 * 1000);
cleanup.unref();

const closeVisitors = () => closeStaleAnonymousVisits().catch((err) => console.error('Visitor cleanup failed:', err.message));
closeVisitors();
const visitorSweep = setInterval(closeVisitors, 15 * 60 * 1000);
visitorSweep.unref();

const shutdown = () => {
  closeAllClients();
  server.close(() => pool.end().finally(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
