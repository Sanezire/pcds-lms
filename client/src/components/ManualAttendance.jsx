import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../api.js';
import { useLiveReload } from '../live.js';
import { Field } from './Field.jsx';
import IconButton from './IconButton.jsx';
import Modal from './Modal.jsx';
import Pagination from './Pagination.jsx';
import { formatMinutes } from '../durations.js';
import { confirmDelete } from '../confirm.js';
import { showErrorToast, showSuccessToast } from '../toast.js';
import { yearLabel } from '../yearLevels.js';
import { CATEGORIES, CATEGORY_FILTERS, CATEGORY_KEYS, categoryOf } from '../categories.js';
import CategoryBadge from './CategoryBadge.jsx';
import VisitorName from './VisitorName.jsx';

const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
];

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const formatTime = (iso) => (iso ? fmt.format(new Date(iso)) : '');
const clockFmt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const formatClock = (iso) => (iso ? clockFmt.format(new Date(iso)) : '–');
const dayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const genderLabel = (v) => GENDERS.find((g) => g.value === v)?.label || v;

function NewEntryForm({ record, onSaved, onClose }) {
  // Only people in the records (students, faculty or visitors) can be recorded;
  // their details come from the record and cannot be typed in. An entry that is
  // being edited stays in its own category.
  const [category, setCategory] = useState(record?.category || 'student');
  const [student, setStudent] = useState(record || null);
  const requestId = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const words = categoryOf(category);
  const anonymous = category === 'visitor' && !record;
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function pick(s) {
    setStudent(s);
    setError('');
    setFormError('');
  }

  async function onSubmit(e) {
    e.preventDefault();
    setFormError('');
    if (!anonymous && !student) return setError(`Choose a ${words.person} from the search results.`);
    if (!record && student?.inactive) return setError(`This ${words.person} is inactive and cannot be timed in.`);

    setSubmitting(true);
    try {
      const body = anonymous ? { category, requestId: requestId.current } : { category, studentId: student.studentId };
      const data = record
        ? await api(`/manual-attendance/${record.category}/${record.id}`, { method: 'PATCH', body })
        : await api('/manual-attendance', { method: 'POST', body });
      onSaved(data.record);
    } catch (err) {
      setFormError(err.message);
      setSubmitting(false);
    }
  }

  const show = (v) => v ?? '';
  return (
    <form onSubmit={onSubmit} noValidate>
      {!record && (
        <div className="entry-status-filter entry-category-pick" role="group" aria-label="Who is this for">
          <span className="entry-filter-label" aria-hidden="true">
            Who
          </span>
          <div className="seg">
            {CATEGORY_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                className={`seg-btn${category === key ? ' is-active' : ''}`}
                aria-pressed={category === key}
                onClick={() => {
                  if (key === category) return;
                  setCategory(key);
                  setStudent(null);
                  setError('');
                  setFormError('');
                }}
              >
                {CATEGORIES[key].label}
              </button>
            ))}
          </div>
        </div>
      )}
      <p className="modal-note">
        {anonymous
          ? 'Visitors do not need to be registered. Time In is recorded as a Visitor when you submit.'
          : record
            ? `Search for a different ${words.person} to move this entry to them. The recorded times stay the same.`
            : `Search for the ${words.person} in the ${words.person === 'faculty member' ? 'faculty' : words.person} records. Time In is recorded when you submit.`}
      </p>
      {formError && (
        <div className="alert alert-error" role="alert">
          {formError}
        </div>
      )}
      {!anonymous && (
        <StudentSearch
          key={category}
          category={category}
          onPick={pick}
          onVisitor={record ? null : () => {
            setCategory('visitor');
            setStudent(null);
            setError('');
            setFormError('');
          }}
        />
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {!anonymous && (
        <>
          <Field label="Name" name="name" readOnly tabIndex={-1} placeholder={`Choose a ${words.person} above`} value={show(student?.name)} />
          <Field label={words.idLabel} name="studentId" readOnly tabIndex={-1} value={show(student?.studentId)} />
          <Field label={words.groupLabel} name="course" readOnly tabIndex={-1} value={show(student?.course)} />
          {category === 'student' && (
            <Field label="Year level" name="yearLevel" readOnly tabIndex={-1} value={student?.yearLevel ? yearLabel(student.yearLevel) : ''} />
          )}
          <Field label="Gender" name="gender" readOnly tabIndex={-1} value={student ? genderLabel(student.gender) : ''} />
        </>
      )}
      <div className="modal-actions">
        <button type="button" className="btn btn-quiet btn-lg" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary btn-lg" disabled={submitting || (!anonymous && !student)}>
          {submitting ? (record ? 'Saving…' : 'Recording…') : record ? 'Save changes' : 'Record Time In'}
        </button>
      </div>
    </form>
  );
}

// Looks people up in the records of one category. Choosing one fills in the form.
function StudentSearch({ category = 'student', onPick, onVisitor = null }) {
  const words = categoryOf(category);
  const inputId = useId();
  const [term, setTerm] = useState('');
  const [results, setResults] = useState(null); // null = not searched yet
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    const q = term.trim();
    latest.current += 1;
    const ticket = latest.current;
    if (q.length < 2) {
      setResults(null);
      setSearching(false);
      setFailed(false);
      return undefined;
    }
    setSearching(true);
    // Wait for a pause in typing so each keystroke does not hit the server.
    const timer = setTimeout(async () => {
      try {
        const data = await api(`/manual-attendance/students?q=${encodeURIComponent(q)}&category=${category}`);
        if (ticket !== latest.current) return; // an older search finishing late
        setResults(data.students);
        setFailed(false);
      } catch {
        if (ticket !== latest.current) return;
        setResults(null);
        setFailed(true);
      } finally {
        if (ticket === latest.current) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [term, category]);

  function pick(student) {
    onPick(student);
    setTerm('');
  }

  return (
    <div className="field student-search">
      <label htmlFor={inputId}>Find a {words.person}</label>
      <div className="input-wrap">
        <input
          id={inputId}
          type="search"
          autoComplete="off"
          placeholder={`Search by name or ${words.idLabel.toLowerCase()}`}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </div>
      <div className="student-results-status" role="status">
        {searching && <span className="muted">Searching…</span>}
        {!searching && failed && <span className="error-text">Search is unavailable. Try again in a moment.</span>}
        {!searching && !failed && results && results.length === 0 && (
          <span className="muted">
            No {words.person} found. Only {words.plural.toLowerCase()} in the records can be recorded here.{' '}
            {onVisitor && (
              <button type="button" className="link-button" onClick={onVisitor}>
                Record as a Visitor instead
              </button>
            )}
          </span>
        )}
      </div>
      {!searching && results && results.length > 0 && (
        <ul className="student-results">
          {results.map((s) => (
            <li key={s.studentId}>
              <button type="button" className="student-result" onClick={() => pick(s)}>
                <span className="student-result-main">
                  <span className="record-name">{s.name}</span>
                  <span className="record-sub">
                    {[s.studentId, s.course, s.yearLevel ? yearLabel(s.yearLevel) : ''].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {s.inactive ? (
                  <span className="status status-out">Inactive</span>
                ) : (
                  s.timedIn && <span className="status status-in">Timed in</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RecordDetails({ record, onTimedOut, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = !record.timeOut;

  async function timeOut() {
    setBusy(true);
    setError('');
    try {
      const data = await api(`/manual-attendance/${record.category}/${record.id}/time-out`, { method: 'POST' });
      onTimedOut(data.record);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <dl className="details modal-details">
        <div>
          <dt>Name</dt>
          <dd><VisitorName name={record.name} /></dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{categoryOf(record.category).label}</dd>
        </div>
        {!record.anonymous && (
          <>
            <div>
              <dt>{categoryOf(record.category).idLabel}</dt>
              <dd>{record.studentId}</dd>
            </div>
            <div>
              <dt>{categoryOf(record.category).groupLabel}</dt>
              <dd>{record.course || 'Not recorded'}</dd>
            </div>
          </>
        )}
        {record.category === 'student' && (
          <div>
            <dt>Year level</dt>
            <dd>{record.yearLevel ? yearLabel(record.yearLevel) : 'Not recorded'}</dd>
          </div>
        )}
        {!record.anonymous && (
          <div>
            <dt>Gender</dt>
            <dd>{genderLabel(record.gender)}</dd>
          </div>
        )}
        <div>
          <dt>Time In</dt>
          <dd>{formatTime(record.timeIn)}</dd>
        </div>
        {!active && (
          <div>
            <dt>Time Out</dt>
            <dd>{formatTime(record.timeOut)}</dd>
          </div>
        )}
      </dl>
      <div className="modal-actions">
        <button type="button" className="btn btn-quiet btn-lg" onClick={onClose}>
          Close
        </button>
        {active && (
          <button type="button" className="btn btn-primary btn-lg" onClick={timeOut} disabled={busy}>
            {busy ? 'Saving…' : 'Time Out'}
          </button>
        )}
      </div>
    </>
  );
}

const STATUSES = [
  { value: 'all', label: 'All' },
  { value: 'in', label: 'Timed in' },
  { value: 'out', label: 'Timed out' },
];

const dayBefore = (key) => new Date(new Date(`${key}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10);

function dayHeading(day, today) {
  if (day === today) return 'Today';
  if (day === dayBefore(today)) return 'Yesterday';
  return dayLong.format(new Date(`${day}T00:00:00Z`));
}

export function groupByDay(records) {
  const groups = [];
  for (const r of records) {
    const last = groups[groups.length - 1];
    if (last && last.day === r.day) last.records.push(r);
    else groups.push({ day: r.day, records: [r] });
  }
  return groups;
}

const stayOf = (r) => (r.timeOut ? formatMinutes((new Date(r.timeOut) - new Date(r.timeIn)) / 60000) : '–');

function RowMenu({ name, onDelete, disabled }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const trigger = useRef(null);
  const item = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    item.current?.focus();
    const onDown = (e) => {
      if (!wrap.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div
      className="row-menu"
      ref={wrap}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="icon-btn row-menu-trigger"
        aria-label={`More actions for ${name}`}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
      >
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
          <circle cx="4" cy="10" r="1.7" fill="currentColor" />
          <circle cx="10" cy="10" r="1.7" fill="currentColor" />
          <circle cx="16" cy="10" r="1.7" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <ul className="row-menu-list" role="menu">
          <li role="none">
            <button
              type="button"
              role="menuitem"
              ref={item}
              className="row-menu-item"
              onClick={() => {
                setOpen(false);
                onDelete();
              }}
            >
              Delete…
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

function Cell({ label, value, className }) {
  return (
    <span className={`cell ${className}`}>
      <span className="cell-label">{label}</span>
      <span className="cell-value">{value}</span>
    </span>
  );
}

export function EntryRow({ record: r, busy, onOpen, onEdit, onDelete }) {
  const inside = !r.timeOut;
  return (
    <li
      className="entry"
      onClick={(e) => {
        if (!e.target.closest('.entry-actions, .entry-name')) onOpen();
      }}
    >
      <div className="entry-student">
        <button type="button" className="entry-name" onClick={onOpen}>
          <VisitorName name={r.name} />
        </button>
        <span className="entry-sub">
          <CategoryBadge category={r.category} />
          {[r.studentId, r.course, r.yearLevel ? yearLabel(r.yearLevel) : ''].filter(Boolean).join(' · ')}
        </span>
      </div>
      <Cell className="cell-in" label="In" value={formatClock(r.timeIn)} />
      <Cell className="cell-out" label="Out" value={formatClock(r.timeOut)} />
      <Cell className="cell-stay" label="Stay" value={stayOf(r)} />
      <span className="entry-state">
        <span className={`status ${inside ? 'status-in' : 'status-muted'}`}>{inside ? 'Timed in' : 'Timed out'}</span>
      </span>
      <div className="entry-actions">
        {!r.anonymous && <IconButton kind="edit" label={`Edit ${r.name}`} onClick={onEdit} />}
        <RowMenu name={r.name} onDelete={onDelete} disabled={busy} />
      </div>
    </li>
  );
}

export function EntryGroups({ groups, dayCounts, today, busyId, onOpen, onEdit, onDelete }) {
  return groups.map((g) => {
    const count = dayCounts[g.day] ?? g.records.length;
    return (
      <section className="entry-group" key={g.day} aria-labelledby={`entry-day-${g.day}`}>
        <h3 className="entry-day" id={`entry-day-${g.day}`}>
          <span>{dayHeading(g.day, today)}</span>
          <span className="entry-count">
            {count} {count === 1 ? 'entry' : 'entries'}
          </span>
        </h3>
        <ul className="entry-list">
          {g.records.map((r) => (
            <EntryRow
              key={r.key}
              record={r}
              busy={busyId === r.key}
              onOpen={() => onOpen(r.key)}
              onEdit={() => onEdit(r.key)}
              onDelete={() => onDelete(r)}
            />
          ))}
        </ul>
      </section>
    );
  });
}

export default function ManualAttendance({ inTab = false }) {
  const searchId = useId();
  const dateId = useId();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [modal, setModal] = useState(null); // { type: 'new' } | { type: 'record', id } | { type: 'edit', id }
  const [busyId, setBusyId] = useState(null);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [refreshKey, setRefreshKey] = useState(0);
  const latest = useRef(0);
  const quiet = useRef(false);
  const topRef = useRef(null);

  useEffect(() => {
    const next = search.trim();
    if (next === term) return undefined;
    const timer = setTimeout(() => {
      setTerm(next);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, term]);

  useEffect(() => {
    const id = ++latest.current;
    const silent = quiet.current;
    quiet.current = false;
    const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (term) qs.set('search', term);
    if (status !== 'all') qs.set('status', status);
    if (category) qs.set('category', category);
    if (date) qs.set('date', date);
    api(`/manual-attendance?${qs}`)
      .then((r) => {
        if (id !== latest.current) return;
        setData(r);
        setLoadError('');
        if (r.page !== page) setPage(r.page);
      })
      .catch((err) => {
        if (id === latest.current && !silent) setLoadError(err.message);
      });
  }, [term, status, category, date, page, pageSize, refreshKey]);

  const reload = useCallback(() => setRefreshKey((k) => k + 1), []);
  useLiveReload(['attendance'], () => {
    quiet.current = true;
    reload();
  });

  const records = data?.records;
  const selected = modal?.type === 'record' ? records?.find((r) => r.key === modal.id) : null;
  const editing = modal?.type === 'edit' ? records?.find((r) => r.key === modal.id) : null;
  const close = () => setModal(null);
  const filtering = Boolean(term || status !== 'all' || category || date);

  const saved = (message) => (record) => {
    close();
    reload();
    showSuccessToast(message, record?.name);
  };

  async function remove(r) {
    const ok = await confirmDelete({
      title: 'Delete this record?',
      text: `The attendance record for ${r.name} (${r.studentId}) will be permanently removed.`,
    });
    if (!ok) return;
    setBusyId(r.key);
    try {
      await api(`/manual-attendance/${r.category}/${r.id}`, { method: 'DELETE' });
      if (modal?.id === r.key) close();
      reload();
      showSuccessToast('Record deleted', r.name);
    } catch (err) {
      if (err.status !== 404) setLoadError(err.message);
      reload();
    } finally {
      setBusyId(null);
    }
  }

  function clearFilters() {
    setSearch('');
    setTerm('');
    setStatus('all');
    setCategory('');
    setDate('');
    setPage(1);
  }

  function chooseStatus(value) {
    setStatus(value);
    setPage(1);
  }

  function goToPage(n) {
    setPage(n);
    topRef.current?.scrollIntoView({ block: 'start' });
  }

  // Outside library hours the form would be refused anyway, so say so up front
  // instead of opening it. If the check itself fails, the form opens and the
  // server still decides.
  async function openNewEntry() {
    try {
      const status = await api('/manual-attendance/library-status');
      if (!status.open) {
        showErrorToast('The library is closed', `Attendance can only be recorded during library hours: ${status.hours}.`);
        return;
      }
    } catch {
      /* open the form; the server checks the hours again */
    }
    setModal({ type: 'new' });
  }

  return (
    <section className="panel" aria-labelledby={inTab ? undefined : 'manual-h'}>
      <div className="panel-head" ref={topRef}>
        <div>
          {!inTab && (
            <h2 id="manual-h" className="title-with-icon">
              <img className="title-icon" src="/images/manual_attendance_icon.png" alt="" />
              Manual Attendance
            </h2>
          )}
          <p className="muted">For students, faculty and visitors without an RFID card.</p>
        </div>
        <button type="button" className="btn btn-primary btn-lg" onClick={openNewEntry}>
          <img className="btn-icon" src="/images/add_student_icon.png" alt="" />
          Add entry
        </button>
      </div>

      <div className="entry-bar">
        <div className="entry-filters">
          <div className="field entry-search">
            <label htmlFor={searchId}>Search</label>
            <div className="input-wrap">
              <input
                id={searchId}
                type="search"
                autoComplete="off"
                placeholder="Name or ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="entry-status-filter" role="group" aria-label="Show entries">
            <span className="entry-filter-label" aria-hidden="true">
              Status
            </span>
            <div className="seg">
              {STATUSES.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  className={`seg-btn${status === s.value ? ' is-active' : ''}`}
                  aria-pressed={status === s.value}
                  onClick={() => chooseStatus(s.value)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="entry-status-filter" role="group" aria-label="Show who">
            <span className="entry-filter-label" aria-hidden="true">
              Who
            </span>
            <div className="seg">
              {CATEGORY_FILTERS.map((c) => (
                <button
                  key={c.value || 'all'}
                  type="button"
                  className={`seg-btn${category === c.value ? ' is-active' : ''}`}
                  aria-pressed={category === c.value}
                  onClick={() => {
                    setCategory(c.value);
                    setPage(1);
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field entry-date">
            <label htmlFor={dateId}>Date</label>
            <div className="input-wrap">
              <input
                id={dateId}
                type="date"
                value={date}
                max={data?.today}
                onChange={(e) => {
                  setDate(e.target.value);
                  setPage(1);
                }}
              />
            </div>
          </div>
          {filtering && (
            <button type="button" className="btn btn-quiet entry-clear" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        <div className="entry-head" aria-hidden="true">
          <span>Name</span>
          <span>In</span>
          <span>Out</span>
          <span>Stay</span>
          <span>Status</span>
          <span />
        </div>
      </div>

      {loadError && (
        <div className="alert alert-error" role="alert">
          {loadError}
        </div>
      )}

      {!data && !loadError && <p className="muted">Loading records…</p>}

      {records && records.length === 0 && (
        <p className="empty">
          {filtering ? 'No entries match your search or filters.' : 'No manual entries yet. Add an entry to record a Time In.'}
        </p>
      )}

      {records && records.length > 0 && (
        <>
          <EntryGroups
            groups={groupByDay(records)}
            dayCounts={data.dayCounts}
            today={data.today}
            busyId={busyId}
            onOpen={(id) => setModal({ type: 'record', id })}
            onEdit={(id) => setModal({ type: 'edit', id })}
            onDelete={remove}
          />
          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            pageSize={data.pageSize}
            total={data.total}
            onPage={goToPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            label="Manual attendance pages"
            nouns={['entry', 'entries']}
          />
        </>
      )}

      {modal?.type === 'new' && (
        <Modal title="Manual Attendance" onClose={close}>
          <NewEntryForm onSaved={saved('Time In recorded')} onClose={close} />
        </Modal>
      )}
      {editing && (
        <Modal title="Edit attendance record" onClose={close}>
          <NewEntryForm record={editing} onSaved={saved('Record updated')} onClose={close} />
        </Modal>
      )}
      {selected && (
        <Modal title="Attendance record" onClose={close}>
          <RecordDetails record={selected} onTimedOut={saved('Time Out recorded')} onClose={close} />
        </Modal>
      )}
    </section>
  );
}
