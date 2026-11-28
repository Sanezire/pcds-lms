import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Avatar from './Avatar.jsx';
import { PHOTO_ACCEPT, PHOTO_RULES, checkPhoto } from '../profilePhoto.js';

export default function PhotoField({ url, photo, onChange, busy = false, error = '', note = '' }) {
  const inputRef = useRef(null);
  const helpId = useId();
  const [problem, setProblem] = useState('');
  const preview = useMemo(() => (photo.file ? URL.createObjectURL(photo.file) : null), [photo.file]);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const shown = photo.file ? preview : photo.remove ? null : url;
  const canRemove = Boolean(photo.file) || (Boolean(url) && !photo.remove);

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const why = await checkPhoto(file);
    setProblem(why);
    if (!why) onChange({ file, remove: false });
  }

  function remove() {
    setProblem('');
    onChange(photo.file ? { file: null, remove: false } : { file: null, remove: true });
  }

  const message = problem || error;

  return (
    <div className="field photo-field">
      <span className="photo-field-label">
        Profile photo <span className="muted">(optional)</span>
      </span>
      <div className="photo-field-body">
        <Avatar key={shown || 'none'} url={shown} size={76} />
        <div className="photo-field-controls">
          <input ref={inputRef} type="file" accept={PHOTO_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={pick} />
          <div className="photo-field-buttons">
            <button type="button" className="btn btn-quiet" onClick={() => inputRef.current?.click()} disabled={busy} aria-describedby={helpId}>
              {busy ? 'Uploading…' : shown ? 'Change photo' : 'Choose photo'}
            </button>
            {canRemove && (
              <button type="button" className="btn btn-quiet btn-danger" onClick={remove} disabled={busy}>
                Remove photo
              </button>
            )}
          </div>
          <p className="photo-field-rules muted" id={helpId}>
            {PHOTO_RULES}
          </p>
          {note && !message && <p className="photo-field-rules muted">{note}</p>}
          {message && (
            <p className="photo-field-error" role="alert">
              {message}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
