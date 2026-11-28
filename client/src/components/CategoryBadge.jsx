import { categoryOf } from '../categories.js';

export default function CategoryBadge({ category }) {
  if (!category) return null;
  return <span className={`cat-badge cat-${category}`}>{categoryOf(category).label}</span>;
}
