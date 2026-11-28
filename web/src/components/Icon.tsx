const PATHS: Record<string, string> = {
  overview: 'M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm10 0h6v-9h-6v9Zm0-16v5h6V4h-6Z',
  posts: 'M4 5h16v14H4V5Zm2 2v7l3-3 3 3 4-4 2 2V7H6Zm0 10h12v-.2l-2-2-4 4-3-3-3 3V17Z',
  compare: 'M5 20V10h3v10H5Zm5.5 0V4h3v16h-3ZM16 20v-7h3v7h-3Z',
  sync: 'M12 5a7 7 0 0 1 6.3 4H16v2h6V5h-2v2.3A9 9 0 0 0 3 12h2a7 7 0 0 1 7-7Zm7 7a7 7 0 0 1-13.3 3H8v-2H2v6h2v-2.3A9 9 0 0 0 21 12h-2Z',
  up: 'M12 6l6 8H6l6-8Z',
  down: 'M12 18l-6-8h12l-6 8Z',
  external: 'M14 4h6v6h-2V7.4l-7.3 7.3-1.4-1.4L16.6 6H14V4ZM5 6h6v2H7v9h9v-4h2v6H5V6Z',
  logout: 'M10 4h8v16h-8v-2h6V6h-6V4ZM3 12l4-4v3h7v2H7v3l-4-4Z',
  grid: 'M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z',
  table: 'M4 5h16v14H4V5Zm2 2v2h12V7H6Zm0 4v2h12v-2H6Zm0 4v2h12v-2H6Z',
  search: 'M10 4a6 6 0 0 1 4.8 9.6l5 5-1.4 1.4-5-5A6 6 0 1 1 10 4Zm0 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  back: 'M14 6l-6 6 6 6 1.4-1.4L10.8 12l4.6-4.6L14 6Z',
  planner: 'M7 2h2v2h6V2h2v2h3v17H4V4h3V2Zm-1 8v9h12v-9H6Zm0-4v2h12V6H6Zm2 6h3v3H8v-3Z',
  followers: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-3.3 0-7 1.6-7 4v3h14v-3c0-2.4-3.7-4-7-4Zm9-5V5h-2v3h-3v2h3v3h2v-3h3V8h-3Z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z',
  trash: 'M9 3h6l1 2h4v2H4V5h4l1-2ZM6 9h12l-1 12H7L6 9Zm3 2v8h2v-8H9Zm4 0v8h2v-8h-2Z',
  link: 'M10.6 13.4a3 3 0 0 0 4.2 0l3.5-3.5a3 3 0 0 0-4.2-4.2l-1.2 1.2 1.4 1.4 1.2-1.2a1 1 0 0 1 1.4 1.4l-3.5 3.5a1 1 0 0 1-1.4 0l-1.4 1.4Zm2.8-2.8a3 3 0 0 0-4.2 0l-3.5 3.5a3 3 0 0 0 4.2 4.2l1.2-1.2-1.4-1.4-1.2 1.2a1 1 0 0 1-1.4-1.4l3.5-3.5a1 1 0 0 1 1.4 0l1.4-1.4Z',
  chevL: 'M15 5l-7 7 7 7 1.4-1.4L10.8 12l5.6-5.6L15 5Z',
  chevR: 'M9 5l7 7-7 7-1.4-1.4 5.6-5.6-5.6-5.6L9 5Z',
  reels: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 4v8l7-4-7-4Z',
  carousel: 'M7 5h10v14H7V5ZM3 7h2v10H3V7Zm16 0h2v10h-2V7Z',
  image: 'M4 5h16v14H4V5Zm2 2v8l3-3 3 3 4-4 2 2V7H6Zm9 1.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
  story: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 2a7 7 0 1 1 0 14 7 7 0 0 1 0-14Zm0 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  check: 'M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7l-9.2 9.2Z',
  edit: 'M4 17.3V20h2.7L17.8 8.9l-2.7-2.7L4 17.3ZM19.7 7a1 1 0 0 0 0-1.4l-1.3-1.3a1 1 0 0 0-1.4 0l-1.1 1.1 2.7 2.7L19.7 7Z',
  film: 'M4 4h16v16H4V4Zm2 2v2h2V6H6Zm10 0v2h2V6h-2ZM6 10v4h12v-4H6Zm0 6v2h2v-2H6Zm10 0v2h2v-2h-2Z',
  download: 'M11 4h2v8.2l2.6-2.6L17 11l-5 5-5-5 1.4-1.4L11 12.2V4ZM5 18h14v2H5v-2Z',
  warn: 'M12 3 2 20h20L12 3Zm-1 6h2v5h-2V9Zm0 6h2v2h-2v-2Z',
  chevD: 'M5 9l7 7 7-7-1.4-1.4L12 13.2 6.4 7.6 5 9Z',
  copy: 'M8 3h11v14H8V3Zm2 2v10h7V5h-7ZM5 7h2v12h9v2H5V7Z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm1 4v5l4 2-.9 1.8L11 13V7h2Z',
};

export default function Icon({ name, className = 'h-5 w-5' }: { name: keyof typeof PATHS | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" focusable="false">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}
