export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="4.5" cy="6.4" r="1.55" />
      <rect x="9" y="5" width="3.4" height="14" rx="0.65" />
      <path d="M4.5 10.2V19M21 5l-8.6 7 8.6 7" />
    </svg>
  );
}
