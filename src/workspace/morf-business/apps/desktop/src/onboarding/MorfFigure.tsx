import { MorfCharacter } from '../components/MorfCharacter';

/**
 * Morf where he stands on a page: his gentle float, his blinks and antenna twitches, and his shadow.
 * `data-morph` names him for the page-turn view transition, which carries him to his spot on the next page.
 */
export function MorfFigure() {
  return (
    <figure className="ow__mascot" data-morph="morf" aria-hidden="true">
      <MorfCharacter className="ow__morf" />
      <span className="ow__shadow" />
    </figure>
  );
}
