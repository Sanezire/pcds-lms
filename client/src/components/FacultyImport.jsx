import { useRef, useState } from 'react';
import { api } from '../api.js';
import { showSuccessToast } from '../toast.js';

const TEMPLATE =
  'rfid_number,faculty_id,full_name,department,gender\r\n' +
  '3E5CCBF0,FAC-0012,Maria Clara Santos,College of Computing,female\r\n' +
  ',FAC-0013,Jose Andres Reyes,College of Education,male\r\n';
const MAX_FILE_BYTES = 9 * 1024 * 1024;
const number = new Intl.NumberFormat();
const GENDER_LABELS = { male: 'Male', female: 'Female', other: 'Other' };

export default function FacultyImport({ onImported }) {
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
      const r = await api('/faculty/import', { method: 'POST', body: { csv: text, commit } });
      setResult(r);
      if (commit) {
        showSuccessToast('Import complete', `${r.added} added, ${r.skipped} skipped, ${r.failed} failed`);
        onImported();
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
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'faculty-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const done = result?.committed;
  return (
    <div className="student-import">
      <p className="muted">
        Upload a .csv file with the columns <code>faculty_id</code>, <code>full_name</code>, <code>department</code> and{' '}
        <code>gender</code>. The <code>rfid_number</code> column is optional: leave it out or leave a cell blank and the
        faculty member is saved without a card. A faculty ID that is already registered is skipped and nothing about
        that person is changed. Each faculty ID is used once per file, and an ID or card that belongs to someone else
        is refused. The file is checked first and nothing is saved until you confirm.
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
              Import finished: {number.format(result.added)} added, {number.format(result.skipped)} skipped,{' '}
              {number.format(result.failed)} failed.
            </div>
          ) : (
            <p role="status">
              {number.format(result.total)} {result.total === 1 ? 'row' : 'rows'} checked. Nothing is saved until you
              confirm.
            </p>
          )}

          <dl className="import-summary">
            {[
              ['added', done ? 'Added' : 'New faculty', result.added],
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
                  First {result.preview.length} of {number.format(result.added)} new faculty.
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
                      <td>{GENDER_LABELS[r.gender] || r.gender}</td>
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
              {done ? 'Import another file' : 'Cancel'}
            </button>
            {!done && (
              <button type="button" className="btn btn-primary" disabled={busy || result.added === 0} onClick={() => run(file.text, true)}>
                {busy ? 'Importing…' : 'Confirm import'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
