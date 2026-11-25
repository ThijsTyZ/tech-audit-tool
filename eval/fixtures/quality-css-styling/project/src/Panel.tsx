export function Panel({ title }: { readonly title: string }): JSX.Element {
  return (
    <div className="card">
      <button className="button" type="button">{title}</button>
      <div className="modal dropdown tooltip toast" />
      <p style={{ color: 'gray' }}>Details</p>
    </div>
  );
}
