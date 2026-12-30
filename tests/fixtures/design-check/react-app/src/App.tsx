import { Card } from './Card';

const ships = ['Aurelia', 'Bright Tern', 'Calluna'];

export function App() {
  return (
    <main>
      <h1>Fleet</h1>
      <p className="lede">Three ships are in port</p>
      {ships.map((ship) => (
        <Card key={ship} title={ship}>
          <p className="note">Ready to sail</p>
        </Card>
      ))}
    </main>
  );
}
