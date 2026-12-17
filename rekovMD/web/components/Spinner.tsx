import type { FC } from 'react';

interface SpinnerProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  label?: string;
}

const SIZE_MAP = {
  xs: 12,
  sm: 14,
  md: 18,
  lg: 28,
} as const;

export const Spinner: FC<SpinnerProps> = ({ size = 'sm', label }) => {
  const px = SIZE_MAP[size];
  return (
    <span
      className="rmd-spinner"
      role="status"
      aria-label={label || 'Loading'}
      style={{
        width: px,
        height: px,
        borderWidth: size === 'lg' ? 2.5 : 2,
      }}
    />
  );
};
