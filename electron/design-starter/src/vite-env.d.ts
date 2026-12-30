import 'react';

declare module 'react' {
  // Lets a style carry a custom property: style={{ '--i': 3 }}.
  interface CSSProperties {
    [name: `--${string}`]: string | number | undefined;
  }
}
