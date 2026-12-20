import { cn } from '@/lib/utils';

type AfuCloudLogoProps = {
  className: string;
};

export function AfuCloudLogo({ className }: AfuCloudLogoProps) {
  return (
    <span aria-hidden="true" className={cn('inline-flex shrink-0', className)}>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" className="h-full w-full">
        <path
          d="M32 100C17 100 8 89 8 75C8 62 18 52 31 50C34 31 49 19 66 19C83 19 96 30 100 46C113 49 121 59 121 73C121 89 110 100 94 100H32Z"
          fill="#07965B"
        />
        <path
          d="M64 38L87 61H73.5V92H54.5V61H41L64 38Z"
          fill="#FFFFFF"
          stroke="#FFFFFF"
          strokeWidth="4"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}