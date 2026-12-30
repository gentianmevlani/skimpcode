import type { ReactNode } from 'react';

const padding = 'card';

export const Card = ({ title, children }: { title: string; children: ReactNode }) => {
  return (
    <section className={padding}>
      <h2>{title}</h2>
      <span className="berth">Berth pending</span>
      {children}
    </section>
  );
};
