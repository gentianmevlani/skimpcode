import { Children, type ReactNode } from 'react';

/** A list whose items arrive one after another, 45 ms apart. After the eighth they come together, so nobody waits. */
export function StaggerList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <ul role="list" className={className}>
      {Children.map(children, (child, index) => (
        <li className="animate-rise" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>{child}</li>
      ))}
    </ul>
  );
}
