export function AccessibleCard({ name, imageUrl, onOpen }: { readonly name: string; readonly imageUrl: string; readonly onOpen: () => void }): JSX.Element {
  return (
    <article>
      <h2>{name}</h2>
      <h3>Details</h3>
      <img src={imageUrl} alt={name} />
      <button type="button" onClick={onOpen}>Open</button>
      <a href="/products" onClick={onOpen}>More</a>
      <label htmlFor="quantity">Quantity</label>
      <input id="quantity" type="number" />
    </article>
  );
}
