export function Banner({ campaign }) {
  fetch(`/api/impressions/${campaign}`, { method: 'POST' });
  return <p className="banner">Winter sale</p>;
}
