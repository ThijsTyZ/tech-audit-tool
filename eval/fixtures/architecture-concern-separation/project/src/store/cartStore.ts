import { create } from 'zustand';

export const useCartStore = create((set) => ({
  items: [] as ReadonlyArray<string>,
  clear: () => set({ items: [] }),
}));
