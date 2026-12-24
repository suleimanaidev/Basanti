"use client";

export type Todo = {
  id: string;
  text: string;
  done: boolean;
  time?: string | null; // "HH:MM" 24h, Asia/Karachi, or null
};

const KEY = "basanti-todos";

export function loadTodos(): Todo[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x.text === "string");
  } catch {
    return [];
  }
}

export function saveTodos(todos: Todo[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(todos));
  } catch {
    /* ignore quota errors */
  }
}

export function newTodo(text: string, time?: string | null): Todo {
  return {
    id: Math.random().toString(36).slice(2) + Date.now().toString(36),
    text: text.trim(),
    done: false,
    time: time || null,
  };
}
