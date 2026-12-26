interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({size = 28, className = ''}: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="64" height="64" rx="16" className="fill-[#13161B] stroke-[#262B34]" strokeWidth="2" />
      <path
        d="M17.5 20.5L32 35L46.5 20.5"
        stroke="#FFFFFF"
        strokeWidth="5.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21.5 34.5L32 45L42.5 34.5"
        stroke="#3B82F6"
        strokeWidth="5.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
