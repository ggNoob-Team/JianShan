import type * as React from "react";
import lake from "../../../../assets/brand/lake.json";

export function PaseoMark(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="700"
      height="700"
      viewBox="0 0 700 700"
      fill="currentColor"
      aria-hidden="true"
      {...props}
    >
      {lake.layers.map(({ name, path }) => (
        <path key={name} d={path} />
      ))}
    </svg>
  );
}

export const PaseoHubMark = PaseoMark;

interface WordmarkProps {
  name: string;
  className?: string;
}

// Keep the name as text: the outlined upstream artwork cannot follow the page language.
export function PaseoLockup({ name, className }: WordmarkProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center gap-2 whitespace-nowrap text-lg font-semibold tracking-tight ${className ?? ""}`}
    >
      <img src="/logo.svg" alt="" width={24} height={24} className="h-full w-auto shrink-0" />
      {name}
    </span>
  );
}

export function PaseoHubLockup({ name, className }: WordmarkProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center gap-3 whitespace-nowrap text-2xl font-semibold tracking-tight md:text-4xl ${className ?? ""}`}
    >
      <img src="/logo.svg" alt="" width={44} height={44} className="h-full w-auto shrink-0" />
      {name}
    </span>
  );
}

export function HubLockup({ className }: { className?: string }) {
  return <PaseoLockup name="Hub" className={className} />;
}
