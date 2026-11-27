import { useSearchParams } from 'react-router-dom';
import StudentRecords from '../components/StudentRecords.jsx';
import PeopleRecords from '../components/PeopleRecords.jsx';

const VIEWS = [
  { id: 'records', label: 'Students', lead: 'Add, import and manage student records.' },
  { id: 'deactivation', label: 'Deactivation', lead: 'Deactivate students individually, in groups, or by importing student IDs.' },
  { id: 'faculty', label: 'Faculty', lead: 'Add and manage faculty records (teachers and instructors).' },
  { id: 'visitors', label: 'Visitors', lead: 'Add and manage visitor records and visitor pass cards.' },
];

export default function Students() {
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.id === params.get('view')) || VIEWS[0];
  return (
    <div className="stats">
      <header className="stats-head">
        <div className="view-tabs" role="tablist" aria-label="Record screens">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view.id === v.id}
              className={`view-tab${view.id === v.id ? ' is-active' : ''}`}
              onClick={() => setParams(v.id === 'records' ? {} : { view: v.id }, { replace: true })}
            >
              {v.label}
            </button>
          ))}
        </div>
        <p className="lead">{view.lead}</p>
      </header>
      {view.id === 'faculty' && <PeopleRecords key="faculty" kind="faculty" />}
      {view.id === 'visitors' && <PeopleRecords key="visitor" kind="visitor" />}
      {(view.id === 'records' || view.id === 'deactivation') && <StudentRecords key={view.id} view={view.id} />}
    </div>
  );
}
