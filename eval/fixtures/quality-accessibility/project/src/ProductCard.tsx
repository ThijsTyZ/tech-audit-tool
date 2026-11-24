export function ProductCard({ name, imageUrl, onOpen }: { readonly name: string; readonly imageUrl: string; readonly onOpen: () => void }): JSX.Element {
  return (
    <article>
      <h2>{name}</h2>
      <h4>Details</h4>
      <img src={imageUrl} />
      <div onClick={onOpen}>Open</div>
      <span tabIndex={3}>Focusable</span>
      <a onClick={onOpen}>More</a>
      <input type="text" />
    </article>
  );
}
