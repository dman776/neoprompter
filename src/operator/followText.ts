import type { FollowClientView } from '../follow';

/** How following is going, in plain words. */
export function followText(view: FollowClientView): string {
  const name = view.master?.name ?? 'it';
  if (view.status === 'connecting') return `Connecting to ${name}…`;
  if (view.status === 'following') return `Following ${name}`;
  if (view.status === 'refused') return `Can't follow ${name}: ${view.reason ?? 'it was refused'}`;
  return (view.reason ?? '').startsWith('Looking for')
    ? (view.reason as string)
    : `Lost ${name}, looking for it`;
}
