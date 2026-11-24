export interface User {
  readonly name: string;
  readonly avatarUrl: string;
}

export function Page({ user }: { readonly user: User }): JSX.Element {
  return <Layout user={user} />;
}

export function Layout({ user }: { readonly user: User }): JSX.Element {
  return <Sidebar user={user} />;
}

export function Sidebar({ user }: { readonly user: User }): JSX.Element {
  return <Avatar user={user} />;
}

export function Avatar({ user }: { readonly user: User }): JSX.Element {
  return <img src={user.avatarUrl} alt={user.name} />;
}
