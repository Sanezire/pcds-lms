// The three kinds of library users and the words the screens use for each.
// "group" is the program (students), department (faculty) or affiliation (visitors).
export const CATEGORIES = {
  student: { label: 'Student', plural: 'Students', person: 'student', idLabel: 'Student ID', groupLabel: 'Course' },
  faculty: { label: 'Faculty', plural: 'Faculty', person: 'faculty member', idLabel: 'Faculty ID', groupLabel: 'Department' },
  visitor: { label: 'Visitor', plural: 'Visitors', person: 'visitor', idLabel: 'Visitor ID', groupLabel: 'Affiliation' },
};

export const CATEGORY_KEYS = Object.keys(CATEGORIES);

// For filters: everyone, or one category.
export const CATEGORY_FILTERS = [
  { value: '', label: 'All' },
  ...CATEGORY_KEYS.map((key) => ({ value: key, label: CATEGORIES[key].plural })),
];

export const categoryOf = (key) => CATEGORIES[key] || CATEGORIES.student;
