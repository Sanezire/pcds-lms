const NUMBERED = /^(Visitor) (#\d+)$/;

export default function VisitorName({ name }) {
  const match = NUMBERED.exec(name || '');
  if (!match) return name;
  return (
    <>
      {match[1]} <span className="visitor-no">{match[2]}</span>
    </>
  );
}
