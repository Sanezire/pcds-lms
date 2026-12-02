import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { showErrorToast, showSuccessToast } from '../toast.js';
import Avatar from './Avatar.jsx';
import Modal from './Modal.jsx';

const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
];
const genderLabel = (v) => GENDERS.find((g) => g.value === v)?.label || v;
const number = new Intl.NumberFormat();
const PAGE_SIZE = 25;
const MAX_FILE_BYTES = 9 * 1024 * 1024;
const DEACTIVATION_TEMPLATE = 'faculty_id\nFAC-001\n';

function DeactivateFacultyCsv({ onDone }) {
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function reset() {
    setFile(null);
    setResult(null);
    setError('');
    if (inputRef.current) inputRef.current.value = '';
  }

  async function run(text, commit) {
    setBusy(true);
    setError('');
    try {
      const r = await api('/faculty/deactivate/import', { method: 'POST', body: { csv: text, commit } });
      setResult(r);
      if (commit) {
        showSuccessToast('Deactivation complete', `${r.deactivated} deactivated, ${r.skipped} skipped, ${r.failed} failed`);
        onDone();
      }
    } catch (err) {
      setResult(null);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onPick(e) {
    const f = e.target.files?.[0];
    setResult(null);
    setError('');
    if (!f) return setFile(null);
    if (!/\.csv$/i.test(f.name)) {
      setFile(null);
      return setError('Choose a .csv file.');
    }
    if (f.size > MAX_FILE_BYTES) {
      setFile(null);
      return setError('That file is too large. Split it into smaller files (under 9 MB).');
    }
    const text = await f.text();
    setFile({ name: f.name, text });
    run(text, false);
  }

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([DEACTIVATION_TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'faculty-deactivation-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const done = result?.committed;
  return (
    <div className="student-import">
      <p className="muted">
        Upload a .csv file with a <code>faculty_id</code> column. Each listed faculty member who is active is
        deactivated: their record and attendance history are kept, but the kiosk and manual attendance no longer accept
        them until they are reactivated. Faculty already inactive and IDs not in the records are listed separately. The
        file is checked first and nothing changes until you confirm.
      </p>
      <div className="student-import-pick">
        <label className="btn btn-quiet file-btn">
          <input ref={inputRef} type="file" accept=".csv,text/csv" onChange={onPick} />
          Choose CSV file
        </label>
        <button type="button" className="btn btn-quiet" onClick={downloadTemplate}>
          Download template
        </button>
        {file && <span className="muted file-name">{file.name}</span>}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {busy && !result && <p className="muted">Checking file…</p>}

      {result && (
        <div className="import-result" aria-live="polite">
          {done ? (
            <div className="alert alert-success" role="status">
              Deactivation finished: {number.format(result.deactivated)} deactivated, {number.format(result.skipped)}{' '}
              skipped, {number.format(result.failed)} failed.
            </div>
          ) : (
            <p role="status">
              {number.format(result.total)} {result.total === 1 ? 'row' : 'rows'} checked. Nothing changes until you
              confirm.
            </p>
          )}

          <dl className="import-summary">
            {[
              ['promoted', done ? 'Deactivated' : 'To deactivate', result.deactivated],
              ['skipped', 'Skipped', result.skipped],
              ['failed', 'Failed', result.failed],
            ].map(([key, label, count]) => (
              <div key={key} className={`summary-${key}${count === 0 ? ' is-zero' : ''}`}>
                <dt>{label}</dt>
                <dd>{number.format(count)}</dd>
              </div>
            ))}
          </dl>

          {!done && result.preview.length > 0 && (
            <div className="table-scroll">
              <table className="stats-table">
                <caption className="muted">
                  First {result.preview.length} of {number.format(result.deactivated)} faculty members to deactivate.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">RFID number</th>
                    <th scope="col">Faculty ID</th>
                    <th scope="col">Name</th>
                    <th scope="col">Department</th>
                    <th scope="col">Gender</th>
                  </tr>
                </thead>
                <tbody>
                  {result.preview.map((r) => (
                    <tr key={r.facultyId}>
                      <td>{r.rfidNumber || <span className="muted">Not assigned</span>}</td>
                      <td>{r.facultyId}</td>
                      <td>{r.fullName}</td>
                      <td>{r.department}</td>
                      <td>{genderLabel(r.gender)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {[
            ['skipped', result.skipped, result.skippedRows],
            ['failed', result.failed, result.failedRows],
          ].map(
            ([key, count, rows]) =>
              count > 0 && (
                <details key={key} className="import-problems" open={key === 'failed' && !done}>
                  <summary>
                    {number.format(count)} {count === 1 ? 'row' : 'rows'} {key}
                  </summary>
                  <ul>
                    {rows.map((p) => (
                      <li key={p.line}>
                        <strong>Line {p.line}</strong>
                        {p.name ? ` (${p.name})` : ''}: {p.reason}
                      </li>
                    ))}
                  </ul>
                  {count > rows.length && <p className="muted">Showing the first {rows.length}.</p>}
                </details>
              )
          )}

          <div className="student-form-actions">
            <button type="button" className="btn btn-quiet" onClick={reset}>
              {done ? 'Deactivate from another file' : 'Cancel'}
            </button>
            {!done && (
              <button type="button" className="btn btn-danger" disabled={busy || result.deactivated === 0} onClick={() => run(file.text, true)}>
                {busy ? 'Deactivating…' : 'Confirm deactivation'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function FacultyList({ refreshKey }) {
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [rfid, setRfid] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [selected, setSelected] = useState([]);
  const [group, setGroup] = useState('');
  const [groups, setGroups] = useState([]);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [modal, setModal] = useState(null);
  const latest = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(term.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [term]);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const r = await api(
        `/faculty?q=${encodeURIComponent(q)}&group=${encodeURIComponent(group)}&rfid=${rfid}&status=${statusFilter}&page=${page}&pageSize=${PAGE_SIZE}`
      );
      if (id !== latest.current) return;
      setData(r);
      setGroups(r.groups);
      if (group && !r.groups.includes(group)) setGroup('');
      setError('');
    } catch (err) {
      if (id === latest.current) setError(err.message);
    }
  }, [q, group, rfid, statusFilter, page]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  async function changeStatus(ids, nextStatus) {
    if (!ids.length) return;
    try {
      const action = nextStatus === 'active' ? 'reactivate' : 'deactivate';
      const r = await api(`/faculty/${action}`, { method: 'POST', body: { facultyIds: ids } });
      showSuccessToast(
        nextStatus === 'active' ? 'Faculty reactivated' : 'Faculty deactivated',
        `${nextStatus === 'active' ? r.reactivated : r.deactivated} updated`
      );
      setSelected([]);
      load();
    } catch (err) {
      showErrorToast('Could not update faculty', err.message);
    }
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const close = () => setModal(null);
  const countIn = (status) => selected.filter((id) => data.records.find((f) => f.id === id)?.status === status).length;

  return (
    <section className="panel table-panel" aria-labelledby="faculty-list-h">
      <div className="table-head">
        <div>
          <h2 id="faculty-list-h">Faculty records</h2>
          {data && (
            <p className="muted">
              {number.format(data.total)} {data.total === 1 ? 'faculty member' : 'faculty members'}
              {q || group || rfid ? ' found' : ''}
            </p>
          )}
        </div>
        <div className="student-filters">
          <div className="filter">
            <label htmlFor="faculty-status">Status</label>
            <select
              id="faculty-status"
              className="field-select"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </select>
          </div>
          <div className="filter student-rfid">
            <label htmlFor="faculty-rfid">RFID</label>
            <select
              id="faculty-rfid"
              className="field-select"
              value={rfid}
              onChange={(e) => {
                setRfid(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All faculty</option>
              <option value="with">With RFID</option>
              <option value="without">Without RFID</option>
            </select>
          </div>
          <div className="filter">
            <label htmlFor="faculty-department">Department</label>
            <select
              id="faculty-department"
              className="field-select"
              value={group}
              onChange={(e) => {
                setGroup(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All departments</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
          <div className="filter student-search">
            <label htmlFor="faculty-search">Search</label>
            <input
              id="faculty-search"
              type="search"
              className="field-select"
              placeholder="Name, faculty ID, department or RFID"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <p className="muted pad">Loading faculty…</p>}
      {data && data.records.length === 0 && (
        <p className="empty">
          {q || group || rfid || statusFilter !== 'active' ? 'No faculty members match your search.' : 'No faculty members yet. Add one on the Faculty tab.'}
        </p>
      )}
      {data && data.records.length > 0 && (
        <>
          {selected.length > 0 && (
            <div className="student-selection-actions">
              <button type="button" className="btn btn-quiet" onClick={() => changeStatus(selected, 'inactive')}>
                Deactivate selected ({countIn('active')})
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => changeStatus(selected, 'active')}>
                Reactivate selected ({countIn('inactive')})
              </button>
            </div>
          )}
          <div className="table-scroll">
            <table className="stats-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select faculty on this page"
                      checked={data.records.length > 0 && data.records.every((f) => selected.includes(f.id))}
                      onChange={(e) => setSelected(e.target.checked ? data.records.map((f) => f.id) : [])}
                    />
                  </th>
                  <th scope="col">Name</th>
                  <th scope="col">Faculty ID</th>
                  <th scope="col">RFID number</th>
                  <th scope="col">Department</th>
                  <th scope="col">Gender</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((f) => (
                  <tr
                    key={f.id}
                    className="student-row"
                    onClick={(e) => {
                      if (!e.target.closest('.student-name-btn, input, button')) setModal({ faculty: f });
                    }}
                  >
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${f.fullName}`}
                        checked={selected.includes(f.id)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setSelected((old) => (e.target.checked ? [...old, f.id] : old.filter((id) => id !== f.id)))}
                      />
                    </td>
                    <td>
                      <button type="button" className="student-name-btn" onClick={() => setModal({ faculty: f })}>
                        <Avatar url={f.photoUrl} size={30} />
                        {f.fullName}
                      </button>
                    </td>
                    <td>{f.facultyId}</td>
                    <td>{f.rfidNumber || <span className="muted">Not assigned</span>}</td>
                    <td>{f.department}</td>
                    <td>{genderLabel(f.gender)}</td>
                    <td className="student-status-cell">
                      <span>{f.status}</span>
                      <button type="button" className="btn btn-quiet" onClick={() => changeStatus([f.id], f.status === 'active' ? 'inactive' : 'active')}>
                        {f.status === 'active' ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {data && totalPages > 1 && (
        <nav className="pager" aria-label="Faculty pages">
          <p className="muted pager-info" role="status">
            Page {page} of {totalPages}
          </p>
          <div className="pager-pages">
            <button type="button" className="btn btn-quiet" onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>
              Previous
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setPage((p) => p + 1)} disabled={page >= totalPages}>
              Next
            </button>
          </div>
        </nav>
      )}
      {modal && (
        <Modal title="Faculty record" className="modal-wide" onClose={close}>
          <div className="student-form student-deactivation-modal">
            <div className="student-form-grid">
              {[
                ['RFID number', modal.faculty.rfidNumber || 'Not assigned'],
                ['Faculty ID', modal.faculty.facultyId],
                ['Full name', modal.faculty.fullName],
                ['Department', modal.faculty.department],
                ['Gender', genderLabel(modal.faculty.gender)],
              ].map(([label, value]) => (
                <div className="field" key={label}>
                  <label>{label}</label>
                  <div className="field-select" aria-readonly="true">
                    {value}
                  </div>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-quiet btn-lg" onClick={close}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-danger btn-lg"
                onClick={async () => {
                  await changeStatus([modal.faculty.id], modal.faculty.status === 'active' ? 'inactive' : 'active');
                  close();
                }}
              >
                {modal.faculty.status === 'active' ? 'Deactivate' : 'Reactivate'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

export default function FacultyDeactivation() {
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <>
      <section className="panel" aria-labelledby="faculty-deactivation-h">
        <div className="table-head student-head">
          <div>
            <h2 id="faculty-deactivation-h">Faculty Deactivation</h2>
            <p className="muted">Deactivate several faculty members at once from a CSV file.</p>
          </div>
        </div>
        <DeactivateFacultyCsv onDone={() => setRefreshKey((k) => k + 1)} />
      </section>
      <FacultyList refreshKey={refreshKey} />
    </>
  );
}
