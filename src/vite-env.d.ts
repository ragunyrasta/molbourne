/// <reference types="vite/client" />

// src/vite-env.d.ts
/// <reference types="vite/client" />

declare module '*.scss' {
  const content: string;
  export default content;
}

declare module '*.css' {
  const content: string;
  export default content;
}

