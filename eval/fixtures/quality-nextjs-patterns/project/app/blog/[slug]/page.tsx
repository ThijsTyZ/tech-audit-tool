export default async function BlogPost({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = await fetch(`https://api.example.com/posts/${slug}`, { cache: 'force-cache' });
  return <article>{JSON.stringify(await post.json())}</article>;
}
