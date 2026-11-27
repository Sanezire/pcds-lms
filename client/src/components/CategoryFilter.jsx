import { useId } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CATEGORY_FILTERS } from '../categories.js';

// Which visitors the analytics count: everyone, or only students, faculty or
// visitors. Kept in the address (?who=) so every chart, the chart previews and a
// refresh all use the same choice.
export function useWho() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('who') || '';
  const who = CATEGORY_FILTERS.some((c) => c.value === raw) ? raw : '';
  const setWho = (value) => {
    const next = new URLSearchParams(params);
    if (value) next.set('who', value);
    else next.delete('who');
    setParams(next, { replace: true });
  };
  return [who, setWho];
}

export default function CategoryFilter() {
  const id = useId();
  const [who, setWho] = useWho();
  return (
    <div className="filter">
      <label htmlFor={id}>Category</label>
      <select id={id} className="field-select" value={who} onChange={(e) => setWho(e.target.value)}>
        {CATEGORY_FILTERS.map((c) => (
          <option key={c.value || 'all'} value={c.value}>
            {c.value ? c.label : 'Students, faculty and visitors'}
          </option>
        ))}
      </select>
    </div>
  );
}
