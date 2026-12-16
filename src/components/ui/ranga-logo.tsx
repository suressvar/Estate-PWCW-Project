import React from "react";

/**
 * Geometric leaf & plot-contour logo mark for Ranga Estates.
 */
export function RangaLogoMark({
  className = "w-8 h-8",
  color = "#164632",
}: {
  className?: string;
  color?: string;
}) {
  return (
    <svg
      viewBox="0 0 100 116"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Outer leaf silhouette */}
      <path
        d="M50 8C30 24 18 46 18 66C18 84 32 96 50 100C68 96 82 84 82 66C82 46 70 24 50 8Z"
        stroke={color}
        strokeWidth="5"
        strokeLinejoin="round"
      />
      {/* Central midrib & stem */}
      <path
        d="M50 10V110"
        stroke={color}
        strokeWidth="5"
        strokeLinecap="round"
      />
      {/* Upper diagonal plot veins */}
      <path
        d="M50 30L33 21M50 30L67 21"
        stroke={color}
        strokeWidth="4.2"
        strokeLinecap="round"
      />
      <path
        d="M50 47L24 34M50 47L76 34"
        stroke={color}
        strokeWidth="4.2"
        strokeLinecap="round"
      />
      {/* Inner plot dividers */}
      <path
        d="M36 40L32 54M64 40L68 54"
        stroke={color}
        strokeWidth="3.8"
        strokeLinecap="round"
      />
      {/* Lower contour / terrace arcs */}
      <path
        d="M50 74C41 64 31 57 19 54M50 74C59 64 69 57 81 54"
        stroke={color}
        strokeWidth="4.2"
        strokeLinecap="round"
      />
      <path
        d="M50 88C41 77 30 70 19 67M50 88C59 77 70 70 81 67"
        stroke={color}
        strokeWidth="4.2"
        strokeLinecap="round"
      />
    </svg>
  );
}
