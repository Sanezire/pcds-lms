import { useCallback, useEffect, useId, useState } from 'react';
import { api } from '../api.js';
import { Field } from './Field.jsx';
import { showErrorToast, showSuccessToast } from '../toast.js';
import Avatar from './Avatar.jsx';
import PhotoField from './PhotoField.jsx';
import { NO_PHOTO_CHANGE, syncPhoto } from '../profilePhoto.js';
import Modal from './Modal.jsx';
import IconButton from './IconButton.jsx';
import FacultyImport from './FacultyImport.jsx';
import { confirmDelete } from '../confirm.js';

// Faculty and visitor records: add one, then find, edit, deactivate or delete them.
// Same layout as the student records. A registered card lets the kiosk find them;
// without a card they can still be timed in from Manual Attendance.

const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
];
const genderLabel = (v) => GENDERS.find((g) => g.value === v)?.label || v;
const number = new Intl.NumberFormat();
const PAGE_SIZE = 25;

const KINDS = {
  faculty: {
    path: '/faculty',
    one: 'faculty member',
    many: 'faculty members',
    title: 'Faculty',
    idKey: 'facultyId',
    idLabel: 'Faculty ID',
    groupKey: 'department',
    groupLabel: 'Department',
    groupAll: 'All departments',
    empty: { rfidNumber: '', facultyId: '', fullName: '', department: '', gender: '' },
    intro: 'Register a faculty member and their card so the kiosk and manual attendance can find them.',
  },
  visitor: {
    path: '/visitors',
    one: 'visitor',
    many: 'visitors',
    title: 'Visitors',
    idKey: 'visitorId',
    idLabel: 'Visitor ID',
    groupKey: 'affiliation',
    groupLabel: 'Affiliation',
    groupAll: 'All affiliations',
    empty: { rfidNumber: '', fullName: '', affiliation: '', gender: '' },
    intro: 'Visitors do not need to be registered: a card the system does not know is recorded as a Visitor automatically. Register a visitor only to keep a named pass card; a Visitor ID (VIS-00001, …) is given automatically.',
  },
};

function Select({ label, error, children, ...props }) {
  const id = useId();
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      <div className="input-wrap">
        <select id={id} className="field-select" aria-invalid={error ? 'true' : undefined} {...props}>
          {children}
        </select>
      </div>
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}

function PersonFields({ kind, values, errors, set, groups, readOnlyId }) {
  const k = KINDS[kind];
  const listId = useId();
  return (
    <div className="student-form-grid">
      <Field label="RFID number" name="rfidNumber" autoComplete="off" spellCheck="false" placeholder="Optional, e.g. 3E5CCBF0" value={values.rfidNumber} onChange={set('rfidNumber')} error={errors.rfidNumber} />
      {kind === 'faculty' ? (
        <Field label="Faculty ID" name="facultyId" autoComplete="off" placeholder="FAC-0012" value={values.facultyId} onChange={set('facultyId')} error={errors.facultyId} />
      ) : (
        readOnlyId && <Field label="Visitor ID" name="visitorId" readOnly tabIndex={-1} value={readOnlyId} />
      )}
      <Field label="Full name" name="fullName" autoComplete="off" value={values.fullName} onChange={set('fullName')} error={errors.fullName} />
      <Field
        label={kind === 'visitor' ? 'Affiliation (optional)' : 'Department'}
        name={k.groupKey}
        list={listId}
        autoComplete="off"
        placeholder={kind === 'visitor' ? 'School, office or organization' : 'Choose from the list or type a department'}
        value={values[k.groupKey]}
        onChange={set(k.groupKey)}
        error={errors[k.groupKey]}
      />
      <datalist id={listId}>
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <Select label="Gender" value={values.gender} onChange={set('gender')} error={errors.gender}>
        <option value="">Select gender</option>
        {GENDERS.map((g) => (
          <option key={g.value} value={g.value}>
            {g.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

function useForm(initial) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const set = (key) => (e) => {
    const v = e.target.value;
    setValues((old) => ({ ...old, [key]: key === 'rfidNumber' || key === 'facultyId' ? v.toUpperCase() : v }));
    setErrors((old) => ({ ...old, [key]: undefined }));
  };
  return { values, setValues, errors, setErrors, set };
}

function AddForm({ kind, groups, onAdded }) {
  const k = KINDS[kind];
  const { values, setValues, errors, setErrors, set } = useForm(k.empty);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [photo, setPhoto] = useState(NO_PHOTO_CHANGE);

  async function submit(e) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      const r = await api(k.path, { method: 'POST', body: values });
      showSuccessToast(r.message, `${r.record.fullName} (${r.record[k.idKey]})`);
      if (kind === 'faculty' && photo.file) {
        try {
          await syncPhoto(`${k.path}/${r.record.id}/photo`, photo);
        } catch (err) {
          showErrorToast('The photo was not saved', err.message);
        }
      }
      setValues(k.empty);
      setErrors({});
      setPhoto(NO_PHOTO_CHANGE);
      onAdded();
    } catch (err) {
      setErrors(err.fields || {});
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="student-form" onSubmit={submit} noValidate>
      {formError && (
        <div className="alert alert-error" role="alert">
          {formError}
        </div>
      )}
      <PersonFields kind={kind} values={values} errors={errors} set={set} groups={groups} />
      {kind === 'faculty' && <PhotoField url={null} photo={photo} onChange={setPhoto} />}
      <div className="student-form-actions">
        <button type="button" className="btn btn-quiet" onClick={() => { setValues(k.empty); setErrors({}); setFormError(''); setPhoto(NO_PHOTO_CHANGE); }}>
          Clear
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? 'Adding…' : `Add ${k.one}`}
        </button>
      </div>
    </form>
  );
}

function Editor({ kind, record, groups, onSaved, onDelete, onClose }) {
  const k = KINDS[kind];
  const start = Object.fromEntries(Object.keys(k.empty).map((key) => [key, record[key] || '']));
  const { values, errors, setErrors, set } = useForm(start);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState(NO_PHOTO_CHANGE);
  const active = record.status === 'active';

  async function run(work, toast) {
    setFormError('');
    setBusy(true);
    try {
      const r = await work();
      showSuccessToast(toast, record.fullName);
      onSaved(r.record);
    } catch (err) {
      setErrors(err.fields || {});
      setFormError(err.message);
      setBusy(false);
    }
  }

  return (
    <form
      className="student-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const r = await api(`${k.path}/${record.id}`, { method: 'PATCH', body: values });
          if (kind === 'faculty') {
            try {
              await syncPhoto(`${k.path}/${record.id}/photo`, photo);
            } catch (err) {
              throw new Error(`The details were saved, but the photo was not updated. ${err.message}`);
            }
          }
          return r;
        }, 'Record updated');
      }}
    >
      {formError && (
        <div className="alert alert-error" role="alert">
          {formError}
        </div>
      )}
      {!active && (
        <div className="alert alert-info" role="status">
          This {k.one} is inactive: their card is refused at the kiosk and they cannot be timed in.
        </div>
      )}
      <PersonFields kind={kind} values={values} errors={errors} set={set} groups={groups} readOnlyId={record.visitorId} />
      {kind === 'faculty' && <PhotoField url={record.photoUrl} photo={photo} onChange={setPhoto} note="The change is saved when you press Save changes." />}
      <div className="modal-actions">
        <button type="button" className="btn btn-quiet btn-danger btn-lg" onClick={onDelete} disabled={busy}>
          Delete
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-lg"
          disabled={busy}
          onClick={() =>
            run(
              () => api(`${k.path}/${record.id}/${active ? 'deactivate' : 'reactivate'}`, { method: 'POST' }),
              active ? 'Deactivated' : 'Reactivated'
            )
          }
        >
          {active ? 'Deactivate' : 'Reactivate'}
        </button>
        <button type="button" className="btn btn-quiet btn-lg" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

export default function PeopleRecords({ kind }) {
  const k = KINDS[kind];
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [group, setGroup] = useState('');
  const [rfid, setRfid] = useState('');
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editing, setEditing] = useState(null);
  const [mode, setMode] = useState('manual');
  const refresh = useCallback(() => setRefreshKey((n) => n + 1), []);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(term.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [term]);

  useEffect(() => {
    let live = true;
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), status });
    if (q) qs.set('q', q);
    if (group) qs.set('group', group);
    if (rfid) qs.set('rfid', rfid);
    api(`${k.path}?${qs}`)
      .then((r) => {
        if (!live) return;
        setData(r);
        setError('');
      })
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [k.path, q, group, rfid, status, page, refreshKey]);

  async function remove(r) {
    const ok = await confirmDelete({
      title: `Delete this ${k.one}?`,
      text: `${r.fullName} (${r[k.idKey]}) will be permanently removed. Someone with attendance records cannot be deleted; deactivate them instead.`,
    });
    if (!ok) return;
    try {
      await api(`${k.path}/${r.id}`, { method: 'DELETE' });
      setEditing(null);
      refresh();
      showSuccessToast('Record deleted', r.fullName);
    } catch (err) {
      setError(err.message);
    }
  }

  const groups = data?.groups || [];
  const totalPages = data ? Math.max(Math.ceil(data.total / PAGE_SIZE), 1) : 1;
  const filtering = Boolean(q || group || rfid || status !== 'active');

  return (
    <>
      <section className="panel" aria-labelledby={`add-${kind}-h`}>
        <div className="table-head student-head">
          <div>
            <h2 id={`add-${kind}-h`}>Add {k.many}</h2>
            <p className="muted">{k.intro}</p>
          </div>
          {kind === 'faculty' && (
            <div className="seg" role="radiogroup" aria-label="How to add faculty">
              {[
                ['manual', 'Enter manually'],
                ['csv', 'Import CSV'],
              ].map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={mode === value} className={`seg-btn${mode === value ? ' is-active' : ''}`} onClick={() => setMode(value)}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        {kind === 'faculty' && mode === 'csv' ? <FacultyImport onImported={refresh} /> : <AddForm kind={kind} groups={groups} onAdded={refresh} />}
      </section>

      <section className="panel table-panel" aria-labelledby={`${kind}-list-h`}>
        <div className="table-head">
          <div>
            <h2 id={`${kind}-list-h`}>{k.title} records</h2>
            {data && (
              <p className="muted">
                {number.format(data.total)} {data.total === 1 ? k.one : k.many}
                {filtering ? ' found' : ''}
              </p>
            )}
          </div>
          <div className="student-filters">
            <div className="filter">
              <label htmlFor={`${kind}-status`}>Status</label>
              <select id={`${kind}-status`} className="field-select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="all">All</option>
              </select>
            </div>
            <div className="filter student-rfid">
              <label htmlFor={`${kind}-rfid`}>RFID</label>
              <select id={`${kind}-rfid`} className="field-select" value={rfid} onChange={(e) => { setRfid(e.target.value); setPage(1); }}>
                <option value="">All {k.many}</option>
                <option value="with">With RFID</option>
                <option value="without">Without RFID</option>
              </select>
            </div>
            <div className="filter">
              <label htmlFor={`${kind}-group`}>{k.groupLabel}</label>
              <select id={`${kind}-group`} className="field-select" value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }}>
                <option value="">{k.groupAll}</option>
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>
            <div className="filter student-search">
              <label htmlFor={`${kind}-search`}>Search</label>
              <input id={`${kind}-search`} type="search" className="field-select" placeholder={`Name, ID, ${k.groupLabel.toLowerCase()} or RFID`} value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
          </div>
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        {!data && !error && <p className="muted pad">Loading {k.many}…</p>}
        {data && data.records.length === 0 && (
          <p className="empty">{filtering ? `No ${k.many} match your search.` : `No ${k.many} yet. Add one above.`}</p>
        )}
        {data && data.records.length > 0 && (
          <div className="table-scroll">
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">{k.idLabel}</th>
                  <th scope="col">RFID number</th>
                  <th scope="col">{k.groupLabel}</th>
                  <th scope="col">Gender</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="student-actions-col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((r) => (
                  <tr
                    key={r.id}
                    className="student-row"
                    onClick={(e) => {
                      if (!e.target.closest('.student-actions, .student-name-btn')) setEditing(r);
                    }}
                  >
                    <td>
                      <button type="button" className="student-name-btn" onClick={() => setEditing(r)}>
                        {kind === 'faculty' && <Avatar url={r.photoUrl} size={30} />}
                        {r.fullName}
                      </button>
                    </td>
                    <td>{r[k.idKey]}</td>
                    <td>{r.rfidNumber || <span className="muted">Not assigned</span>}</td>
                    <td>{r[k.groupKey] || <span className="muted">Not given</span>}</td>
                    <td>{genderLabel(r.gender)}</td>
                    <td>
                      <span className={`status ${r.status === 'active' ? 'status-in' : 'status-muted'}`}>{r.status === 'active' ? 'Active' : 'Inactive'}</span>
                    </td>
                    <td className="student-actions">
                      <IconButton kind="delete" label={`Delete ${r.fullName}`} onClick={() => remove(r)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && totalPages > 1 && (
          <nav className="pager" aria-label={`${k.title} pages`}>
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
        {editing && (
          <Modal title={`${kind === 'faculty' ? 'Faculty' : 'Visitor'} record`} className="modal-wide" onClose={() => setEditing(null)}>
            <Editor
              key={editing.id}
              kind={kind}
              record={editing}
              groups={groups}
              onSaved={() => {
                setEditing(null);
                refresh();
              }}
              onDelete={() => remove(editing)}
              onClose={() => setEditing(null)}
            />
          </Modal>
        )}
      </section>
    </>
  );
}
