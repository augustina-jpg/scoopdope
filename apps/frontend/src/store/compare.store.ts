import { create } from 'zustand';

export interface ComparableCourse {
  id: string;
  title: string;
  level: string;
  category?: string;
  durationHours?: number;
  price?: number;
  rating?: number;
  description?: string;
  enrollments?: number;
  moduleCount?: number;
  prerequisites?: string[];
}

const MAX_COMPARE = 3;

interface CompareState {
  selected: ComparableCourse[];
  add: (course: ComparableCourse) => void;
  remove: (courseId: string) => void;
  toggle: (course: ComparableCourse) => void;
  isSelected: (courseId: string) => boolean;
  clear: () => void;
  isFull: () => boolean;
  /** Number of courses currently selected (for accessible status announcements). */
  count: () => number;
  /** Maximum number of courses that can be compared at once. */
  maxCompare: number;
}

export const useCompareStore = create<CompareState>((set, get) => ({
  selected: [],
  maxCompare: MAX_COMPARE,

  isSelected: (courseId) => get().selected.some((c) => c.id === courseId),
  isFull: () => get().selected.length >= MAX_COMPARE,
  count: () => get().selected.length,

  add: (course) => {
    if (get().isFull()) return;
    if (get().isSelected(course.id)) return;
    set((s) => ({ selected: [...s.selected, course] }));
  },

  remove: (courseId) =>
    set((s) => ({ selected: s.selected.filter((c) => c.id !== courseId) })),

  toggle: (course) => {
    if (get().isSelected(course.id)) get().remove(course.id);
    else get().add(course);
  },

  clear: () => set({ selected: [] }),
}));