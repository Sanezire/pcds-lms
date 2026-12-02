import { useState } from 'react';
import StudentRecords from './StudentRecords.jsx';
import FacultyDeactivation from './FacultyDeactivation.jsx';

const WHO = [
  ['students', 'Students'],
  ['faculty', 'Faculty'],
];

export default function Deactivation() {
  const [who, setWho] = useState('students');
  return (
    <>
      <div className="deactivation-switch">
        <div className="seg" role="radiogroup" aria-label="Who to deactivate">
          {WHO.map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={who === value} className={`seg-btn${who === value ? ' is-active' : ''}`} onClick={() => setWho(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {who === 'students' ? <StudentRecords key="deactivation-students" view="deactivation" /> : <FacultyDeactivation key="deactivation-faculty" />}
    </>
  );
}
