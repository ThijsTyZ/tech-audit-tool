export interface BadgeProps {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'danger';
  readonly isSubtle: boolean;
}

export function Badge({ label, tone, isSubtle }: BadgeProps): JSX.Element {
  return <span className={`badge badge-${tone}${isSubtle ? ' badge-subtle' : ''}`}>{label}</span>;
}
