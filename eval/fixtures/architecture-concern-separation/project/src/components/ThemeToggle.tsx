import { createContext, useContext } from 'react';

export const ThemeContext = createContext('light');

export function ThemeToggle(): JSX.Element {
  const theme = useContext(ThemeContext);
  return <button type="button">{theme}</button>;
}
