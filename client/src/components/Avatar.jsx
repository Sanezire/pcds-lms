import { useState } from 'react';

export function PersonSilhouette() {
  return (
    <svg className="avatar-silhouette" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" fill="#d6e0ea" />
      <circle cx="32" cy="25" r="11" fill="#8fa3b8" />
      <path d="M10 64c0-14 10-23 22-23s22 9 22 23z" fill="#8fa3b8" />
    </svg>
  );
}

export default function Avatar({ url, size, className = '' }) {
  const [failedUrl, setFailedUrl] = useState(null);
  const showPhoto = Boolean(url) && failedUrl !== url;
  return (
    <span className={`avatar ${className}`.trim()} style={size ? { width: size, height: size } : undefined}>
      {showPhoto ? <img src={url} alt="" loading="lazy" onError={() => setFailedUrl(url)} /> : <PersonSilhouette />}
    </span>
  );
}
