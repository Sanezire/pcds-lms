import { categoryOf } from '../categories.js';

// A small label saying whether a row is a faculty member or a visitor. Student
// rows have none unless `always` is set, so the student lists look as before.
export default function CategoryBadge({ category, always = false }) {
  if (!category || (category === 'student' && !always)) return null;
  return <span className={`cat-badge cat-${category}`}>{categoryOf(category).label}</span>;
}
